package videogen

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"aibertai.local/backend/internal/billing"
	"aibertai.local/backend/internal/model"
	"aibertai.local/backend/internal/proxy"
	"aibertai.local/backend/internal/resource"
)

func TestSeedanceReferenceMedia(t *testing.T) {
	pool := videoPool(t)
	ctx := t.Context()
	userID := resource.ID()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email,role) VALUES($1,'视频测试','audio@example.com','admin')`, userID); err != nil {
		t.Fatal(err)
	}
	repo := model.NewPostgres(pool)
	bills := billing.NewService(pool)
	if err := bills.Initialize(ctx); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, videoStorage{}, bills, repo)
	cap, err := model.VideoCapabilitiesFor(model.ProviderVolcengine, "doubao-seedance-2-0-260128")
	if err != nil {
		t.Fatal(err)
	}
	wav := []byte("RIFF\x24\x00\x00\x00WAVEfmt ")
	file, err := service.Upload(ctx, userID, wav)
	if err != nil || file.MIMEType != "audio/wav" || file.Width != 0 || file.Height != 0 {
		t.Fatalf("音频上传结果: %+v %v", file, err)
	}
	ref := Reference{Role: "reference_audio", FileID: file.FileID}
	loaded, err := service.loadInput(ctx, userID, ref, cap.References[3])
	if err != nil || !bytes.Equal(loaded.Data, wav) || loaded.MIMEType != "audio/wav" {
		t.Fatalf("音频读取结果: %+v %v", loaded, err)
	}
	if _, err := service.loadInput(ctx, resource.ID(), ref, cap.References[3]); err == nil {
		t.Fatal("跨用户读取了音频")
	}
	if _, err := service.loadInput(ctx, userID, Reference{Role: "reference_image", FileID: file.FileID}, cap.References[2]); err == nil {
		t.Fatal("音频被当作图片使用")
	}
	if err := validateReferences(model.VideoReferenceImageToVideo, []Reference{ref}, cap); err == nil {
		t.Fatal("Seedance 2.0 不接受纯音频参考")
	}
	input := seedanceInput()
	input.Mode = model.VideoReferenceImageToVideo
	item, err := model.NewService(repo).Create(ctx, userID, model.SaveInput{
		ModelID: "doubao-seedance-2-0-260128", DisplayName: "Seedance 2.0", Kind: model.KindVideo, Protocol: model.ProtocolVideo,
		Provider: model.ProviderVolcengine, BaseURL: "https://ark.example/api/v3", APIKey: "secret",
		Authorization: model.Authorization{UserIDs: []string{userID}},
		VideoConfig: &model.VideoConfig{Modes: []model.VideoMode{input.Mode},
			Defaults: map[model.VideoMode]map[string]json.RawMessage{input.Mode: input.Params}},
		VideoPricing: &model.VideoPricing{Rates: []model.VideoResolutionRate{
			{Resolution: "480p", CreditsPerSecond: "0"}, {Resolution: "720p", CreditsPerSecond: "0"},
			{Resolution: "1080p", CreditsPerSecond: "0"}, {Resolution: "4k", CreditsPerSecond: "0"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	video := seedanceTestMP4(6000)
	videoFile, err := service.Upload(ctx, userID, video)
	if err != nil || videoFile.MIMEType != "video/mp4" || videoFile.Width != 1280 || videoFile.Height != 720 {
		t.Fatalf("视频上传结果: %+v %v", videoFile, err)
	}
	var upstreamURL string
	service.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var request struct {
			Content []struct {
				Role     string               `json:"role"`
				VideoURL struct{ URL string } `json:"video_url"`
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			return nil, err
		}
		for _, entry := range request.Content {
			if entry.Role == "reference_video" {
				upstreamURL = entry.VideoURL.URL
			}
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"cgt-123"}`))}, nil
	})}
	target := proxy.Target{UserID: userID, ModelID: item.ID, UpstreamModel: item.ModelID,
		Protocol: string(model.ProtocolVideo), BaseURL: item.BaseURL, APIKey: item.APIKey}
	input.References = []Reference{{Role: "reference_video", FileID: videoFile.FileID}, ref}
	service.WithPublicURL("http://127.0.0.1:8080")
	if _, err := service.Submit(ctx, target, input, "video-reference"); err == nil {
		t.Fatal("回环地址不能作为方舟的参考视频来源")
	}
	service.WithPublicURL("https://assets.example")
	task, err := service.Submit(ctx, target, input, "video-reference")
	if err != nil {
		t.Fatal(err)
	}
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := service.Wait(wait); err != nil {
		t.Fatal(err)
	}
	address, err := url.Parse(upstreamURL)
	if err != nil || address.Host != "assets.example" || address.Path != "/v1/videos/reference-media.mp4" {
		t.Fatalf("未向方舟传入临时媒体链接: %v", err)
	}
	token := address.Query().Get("token")
	body, size, err := service.OpenReferenceVideo(ctx, token)
	if err != nil {
		t.Fatal(err)
	}
	data, readErr := io.ReadAll(body)
	if err := body.Close(); err != nil {
		t.Fatal(err)
	}
	if readErr != nil || size != int64(len(video)) || !bytes.Equal(data, video) {
		t.Fatalf("临时链接返回的内容不符: %d %v", size, readErr)
	}
	if _, _, err := service.OpenReferenceVideo(ctx, token+"x"); !errors.Is(err, resource.NotFound) {
		t.Fatalf("链接令牌篡改未被拒绝: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE video_job_inputs SET download_expires_at=now() WHERE job_id=$1`, task.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := service.OpenReferenceVideo(ctx, token); !errors.Is(err, resource.NotFound) {
		t.Fatalf("已过期链接未被拒绝: %v", err)
	}
}

func TestSeedanceVideoLifecycle(t *testing.T) {
	t.Run("Ark", func(t *testing.T) { testSeedanceVideoLifecycle(t, false, http.StatusOK) })
	t.Run("NewAPI direct", func(t *testing.T) { testSeedanceVideoLifecycle(t, true, http.StatusOK) })
	t.Run("NewAPI expired direct link", func(t *testing.T) { testSeedanceVideoLifecycle(t, true, http.StatusForbidden) })
}

func testSeedanceVideoLifecycle(t *testing.T, gateway bool, directStatus int) {
	pool := videoPool(t)
	ctx := t.Context()
	userID := resource.ID()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email,role) VALUES($1,'视频测试','seedance@example.com','admin')`, userID); err != nil {
		t.Fatal(err)
	}
	repo := model.NewPostgres(pool)
	baseURL := "https://ark.example/api/v3"
	if gateway {
		baseURL = "https://gateway.example/v1/videos"
	}
	item, err := model.NewService(repo).Create(ctx, userID, model.SaveInput{
		ModelID: "doubao-seedance-2-5-260628", DisplayName: "Seedance 2.5", Kind: model.KindVideo, Protocol: model.ProtocolVideo, Provider: model.ProviderVolcengine,
		BaseURL: baseURL, APIKey: "secret", Authorization: model.Authorization{UserIDs: []string{userID}},
		VideoConfig: &model.VideoConfig{Modes: []model.VideoMode{model.VideoTextToVideo}, Defaults: map[model.VideoMode]map[string]json.RawMessage{
			model.VideoTextToVideo: seedanceInput().Params,
		}},
		VideoPricing: &model.VideoPricing{Rates: []model.VideoResolutionRate{
			{Resolution: "480p", CreditsPerSecond: "10"}, {Resolution: "720p", CreditsPerSecond: "10"}, {Resolution: "1080p", CreditsPerSecond: "10"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	modelID := item.ID
	bills := billing.NewService(pool)
	if err := bills.Initialize(ctx); err != nil {
		t.Fatal(err)
	}
	data := seedanceTestMP4(30000)
	storage := videoStorage{}
	service := NewService(pool, storage, bills, repo)
	submissions := 0
	directDownloads, gatewayDownloads := 0, 0
	service.client = &http.Client{Timeout: 45 * time.Second, Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body := `{"id":"cgt-123"}`
		if r.Method == http.MethodPost {
			submissions++
			deadline, ok := r.Context().Deadline()
			if !ok || gateway && time.Until(deadline) < 6*time.Minute || !gateway && time.Until(deadline) > 45*time.Second {
				t.Error("受理请求超时设置错误")
			}
			if gateway {
				// Simulate multiple worker sweeps while the gateway is still accepting the request.
				if _, err := pool.Exec(r.Context(), `UPDATE video_jobs SET updated_at=now()-interval '3 minutes' WHERE user_id=$1`, userID); err != nil {
					return nil, err
				}
				if err := service.poll(r.Context()); err != nil {
					return nil, err
				}
				body = `{"id":"task-123"}`
			}
		} else if r.URL.Host == "ark.example" {
			body = `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":30}`
		} else if r.URL.Path == "/v1/videos/task-123" {
			body = `{"status":"completed","seconds":"30","metadata":{"url":"https://assets.example/video.mp4?signature=fixture"}}`
		} else {
			if gateway && r.URL.Host == "assets.example" {
				directDownloads++
				if r.Header.Get("Authorization") != "" || r.URL.Query().Get("signature") != "fixture" {
					t.Error("直链签名丢失或发送了网关密钥")
				}
				if directStatus != http.StatusOK {
					return &http.Response{StatusCode: directStatus, Body: io.NopCloser(strings.NewReader("expired"))}, nil
				}
			}
			if gateway && r.URL.Host == "gateway.example" {
				gatewayDownloads++
				if r.URL.Path != "/v1/videos/task-123/content" || r.Header.Get("Authorization") != "Bearer secret" {
					t.Error("网关回退请求地址或认证错误")
				}
			}
			return &http.Response{StatusCode: 200, ContentLength: int64(len(data)), Body: io.NopCloser(bytes.NewReader(data))}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	input := seedanceInput()
	input.Params["duration_seconds"] = json.RawMessage(`30`)
	target := proxy.Target{UserID: userID, ModelID: modelID, UpstreamModel: item.ModelID, Protocol: string(model.ProtocolVideo), BaseURL: item.BaseURL, APIKey: item.APIKey}
	task, err := service.Submit(ctx, target, input, "seedance-30s")
	if err != nil {
		t.Fatal(err)
	}
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := service.Wait(wait); err != nil {
		t.Fatal(err)
	}
	var raw []byte
	if err := pool.QueryRow(ctx, `SELECT pricing_snapshot FROM video_jobs WHERE id=$1`, task.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var price pricingSnapshot
	if err := json.Unmarshal(raw, &price); err != nil || price.MaxDurationMs != 30000 || price.ReservedCredits != "300" {
		t.Fatalf("30 秒积分预估错误: %+v, %v", price, err)
	}
	repeated, err := service.Submit(ctx, target, input, "seedance-30s")
	if err != nil || repeated.ID != task.ID || submissions != 1 {
		t.Fatalf("幂等任务重复提交: %+v, submissions=%d, %v", repeated, submissions, err)
	}
	if err := service.poll(ctx); err != nil {
		t.Fatal(err)
	}
	if gateway && (directDownloads != 1 || (gatewayDownloads == 1) != (directStatus != http.StatusOK) || gatewayDownloads > 1) {
		t.Fatalf("下载路径错误: direct=%d gateway=%d", directDownloads, gatewayDownloads)
	}
	task, err = service.GetTask(ctx, userID, task.ID)
	if err != nil || task.Status != "succeeded" || task.Output == nil || task.Usage == nil {
		t.Fatalf("任务未完成: %+v, %v", task, err)
	}
	if task.Output.Width != 1280 || task.Output.Height != 720 || task.Output.DurationMs != 30000 || task.Usage.Credits != "300" {
		t.Fatalf("30 秒结果归档或结算错误: %+v, %+v", task.Output, task.Usage)
	}
	body, _, _, err := service.OpenOutput(ctx, userID, task.Output.FileID)
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	got, err := io.ReadAll(body)
	if err != nil || !bytes.Equal(data, got) {
		t.Fatalf("30 秒视频下载错误: %v", err)
	}
}

func seedanceTestMP4(durationMs uint32) []byte {
	mvhd, tkhd := make([]byte, 32), make([]byte, 84)
	binary.BigEndian.PutUint32(mvhd[12:16], 1000)
	binary.BigEndian.PutUint32(mvhd[16:20], durationMs)
	binary.BigEndian.PutUint32(tkhd[76:80], 1280<<16)
	binary.BigEndian.PutUint32(tkhd[80:84], 720<<16)
	return append(mp4Box("ftyp", []byte("isom")), mp4Box("moov", append(mp4Box("mvhd", mvhd), mp4Box("trak", mp4Box("tkhd", tkhd))...))...)
}
