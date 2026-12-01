package videogen

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"testing"

	"aibertai.local/backend/internal/model"
	"aibertai.local/backend/internal/proxy"
)

func seedanceInput() GenerateInput {
	return GenerateInput{Mode: model.VideoTextToVideo, Prompt: "海边日落",
		Params: map[string]json.RawMessage{
			"resolution": json.RawMessage(`"720p"`), "aspect_ratio": json.RawMessage(`"adaptive"`),
			"duration_seconds": json.RawMessage(`6`), "generate_audio": json.RawMessage(`false`),
		},
	}
}

func TestCompactGatewayFirstFrame(t *testing.T) {
	frame := image.NewNRGBA(image.Rect(0, 0, 960, 720))
	random := rand.New(rand.NewPCG(1, 2))
	for index := 0; index < len(frame.Pix); index += 4 {
		value := random.Uint32()
		frame.Pix[index], frame.Pix[index+1], frame.Pix[index+2], frame.Pix[index+3] = byte(value), byte(value>>8), byte(value>>16), 255
	}
	var original bytes.Buffer
	if err := png.Encode(&original, frame); err != nil {
		t.Fatal(err)
	}
	input := seedanceInput()
	input.Mode = model.VideoImageToVideo
	input.References = []Reference{{Role: "first_frame", MIMEType: "image/png", Data: original.Bytes()}}
	target := proxy.Target{UpstreamModel: "doubao-seedance-2-0-260128", BaseURL: "https://gateway.example/v1/videos"}
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
		if !bytes.Contains(body, []byte("data:image/jpeg;base64,")) || len(body) >= original.Len()*4/3 {
			t.Error("large opaque gateway first frame was not compacted")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"task-123"}`))}, nil
	})}
	if _, err := submitProvider(t.Context(), client, target, input); err != nil {
		t.Fatal(err)
	}
	compact := compactGatewayFirstFrame(input.References[0])
	configuration, _, err := image.DecodeConfig(bytes.NewReader(compact.Data))
	if err != nil || configuration.Width != 960 || configuration.Height != 720 || input.References[0].MIMEType != "image/png" {
		t.Fatalf("source reference changed or dimensions lost: %+v %v", configuration, err)
	}
	frame.Pix[3] = 0
	var transparent bytes.Buffer
	if err := png.Encode(&transparent, frame); err != nil {
		t.Fatal(err)
	}
	ref := compactGatewayFirstFrame(Reference{MIMEType: "image/png", Data: transparent.Bytes()})
	if ref.MIMEType != "image/png" || !bytes.Equal(ref.Data, transparent.Bytes()) {
		t.Fatal("transparent reference must retain its original pixels")
	}
}

func TestSeedanceSubmission(t *testing.T) {
	for _, modelID := range []string{"doubao-seedance-2-0-260128", "doubao-seedance-2-5-260628"} {
		for _, mode := range []model.VideoMode{model.VideoTextToVideo, model.VideoImageToVideo, model.VideoFirstLastToVideo, model.VideoReferenceImageToVideo} {
			t.Run(modelID+"/"+string(mode), func(t *testing.T) {
				input := seedanceInput()
				input.Mode = mode
				if modelID == "doubao-seedance-2-5-260628" {
					input.Params["duration_seconds"] = json.RawMessage(`30`)
				}
				roles := []string{}
				switch mode {
				case model.VideoImageToVideo:
					roles = []string{"first_frame"}
				case model.VideoFirstLastToVideo:
					roles = []string{"first_frame", "last_frame"}
				case model.VideoReferenceImageToVideo:
					roles = []string{"reference_image", "reference_image"}
				}
				if len(roles) > 0 {
					input.Prompt = ""
				}
				for _, role := range roles {
					input.References = append(input.References, Reference{Role: role, MIMEType: "image/png", Data: []byte("image")})
				}
				if modelID == "doubao-seedance-2-0-260128" && mode == model.VideoReferenceImageToVideo {
					roles = append(roles, "reference_audio", "reference_audio", "reference_video")
					input.References = append(input.References,
						Reference{Role: "reference_audio", MIMEType: "audio/wav", Data: []byte("wav")},
						Reference{Role: "reference_audio", MIMEType: "audio/mpeg", Data: []byte("mp3")},
						Reference{Role: "reference_video", MIMEType: "video/mp4", SourceURL: "https://assets.example/reference.mp4"},
					)
				}
				cap, err := model.VideoCapabilitiesFor(model.ProviderVolcengine, modelID)
				if err != nil {
					t.Fatal(err)
				}
				if err := validateReferences(mode, input.References, cap); err != nil {
					t.Fatal(err)
				}
				client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
					if r.Method != http.MethodPost || r.URL.Path != "/api/v3/contents/generations/tasks" || r.Header.Get("Authorization") != "Bearer secret" || r.Header.Get("Content-Type") != "application/json" {
						t.Fatalf("错误的方舟请求: %s", r.URL)
					}
					var body struct {
						Model      string `json:"model"`
						Duration   int64  `json:"duration"`
						Resolution string `json:"resolution"`
						Ratio      string `json:"ratio"`
						Audio      *bool  `json:"generate_audio"`
						Format     string `json:"output_format"`
						TaskType   string `json:"omni_reference_task_type"`
						Content    []struct {
							Type  string `json:"type"`
							Text  string `json:"text"`
							Role  string `json:"role"`
							Image struct {
								URL string `json:"url"`
							} `json:"image_url"`
							Audio struct {
								URL string `json:"url"`
							} `json:"audio_url"`
							Video struct {
								URL string `json:"url"`
							} `json:"video_url"`
						} `json:"content"`
					}
					decoder := json.NewDecoder(r.Body)
					decoder.DisallowUnknownFields()
					if err := decoder.Decode(&body); err != nil {
						t.Fatal(err)
					}
					seconds, _ := model.VideoDuration(input.Params)
					wantFormat := ""
					if modelID == "doubao-seedance-2-5-260628" {
						wantFormat = "mp4"
					}
					if body.Model != modelID || body.Duration != seconds || body.Resolution != "720p" || body.Ratio != "adaptive" || body.Audio == nil || *body.Audio || body.Format != wantFormat {
						t.Fatalf("方舟参数映射错误: %+v", body)
					}
					if (body.TaskType == "reference") != (modelID == "doubao-seedance-2-5-260628" && mode == model.VideoReferenceImageToVideo) {
						t.Fatalf("任务类型错误: %s", body.TaskType)
					}
					gotRoles := []string{}
					texts := 0
					for _, content := range body.Content {
						if content.Type == "text" {
							texts++
							if content.Text == "" || content.Text != input.Prompt {
								t.Fatalf("提示词映射错误: %s", content.Text)
							}
						} else {
							switch content.Role {
							case "reference_video":
								if content.Type != "video_url" || content.Video.URL != "https://assets.example/reference.mp4" {
									t.Fatalf("参考视频映射错误: %+v", content)
								}
							case "reference_audio":
								expected := "data:audio/wav;base64,d2F2"
								if len(gotRoles) == 3 {
									expected = "data:audio/mp3;base64,bXAz"
								}
								if content.Type != "audio_url" || content.Audio.URL != expected {
									t.Fatalf("参考音频映射错误: %+v", content)
								}
							default:
								if content.Type != "image_url" || content.Image.URL != "data:image/png;base64,aW1hZ2U=" {
									t.Fatalf("参考图映射错误: %+v", content)
								}
							}
							gotRoles = append(gotRoles, content.Role)
						}
					}
					if !slices.Equal(gotRoles, roles) || (texts == 1) != (input.Prompt != "") {
						t.Fatalf("提示词或参考图角色错误: %+v", body.Content)
					}
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"cgt-123"}`))}, nil
				})}
				id, err := submitProvider(t.Context(), client, proxy.Target{UpstreamModel: modelID, BaseURL: "https://ark.example/api/v3/", APIKey: "secret"}, input)
				if err != nil || id != "cgt-123" {
					t.Fatalf("受理结果: %s, %v", id, err)
				}
			})
		}
	}
}

func TestSeedanceQuery(t *testing.T) {
	for _, tc := range []struct {
		name, modelID, body, status string
		ms                          int64
	}{
		{"2.0成功", "doubao-seedance-2-0-260128", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":15}`, "succeeded", 15000},
		{"2.5成功", "doubao-seedance-2-5-260628", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":30}`, "succeeded", 30000},
		{"毫秒精度", "doubao-seedance-2-5-260628", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":25.125}`, "succeeded", 25125},
		{"排队", "doubao-seedance-2-5-260628", `{"status":"queued"}`, "running", 0},
		{"运行", "doubao-seedance-2-5-260628", `{"status":"running"}`, "running", 0},
		{"失败", "doubao-seedance-2-5-260628", `{"status":"failed","error":{"code":"InvalidParameter"}}`, "failed", 0},
		{"过期", "doubao-seedance-2-5-260628", `{"status":"expired"}`, "failed", 0},
		{"取消", "doubao-seedance-2-5-260628", `{"status":"cancelled"}`, "failed", 0},
		{"2.0超时长", "doubao-seedance-2-0-260128", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":16}`, "", 0},
		{"2.5超时长", "doubao-seedance-2-5-260628", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"},"duration":31}`, "", 0},
		{"缺少地址", "doubao-seedance-2-5-260628", `{"status":"succeeded","duration":30}`, "", 0},
		{"缺少时长", "doubao-seedance-2-5-260628", `{"status":"succeeded","content":{"video_url":"https://assets.example/video.mp4"}}`, "", 0},
		{"未知状态", "doubao-seedance-2-5-260628", `{"status":"unknown"}`, "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodGet || r.URL.Path != "/api/v3/contents/generations/tasks/cgt-123" || r.Header.Get("Authorization") != "Bearer secret" {
					t.Fatalf("查询请求错误: %s", r.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			result, err := queryProvider(t.Context(), client, proxy.Target{UpstreamModel: tc.modelID, BaseURL: "https://ark.example/api/v3", APIKey: "secret"}, "cgt-123")
			if tc.status == "" {
				if err == nil {
					t.Fatalf("不应接受无效上游结果: %+v", result)
				}
				return
			}
			if err != nil || result.Status != tc.status || result.DurationMs != tc.ms || result.JobID != "cgt-123" {
				t.Fatalf("查询结果: %+v, %v", result, err)
			}
		})
	}
}

func TestSeedanceSubmissionFailure(t *testing.T) {
	for _, tc := range []struct {
		status   int
		body     string
		rejected bool
	}{
		{400, `{"error":{"code":"InvalidParameter"}}`, true},
		{429, `{}`, false},
		{500, `{}`, false},
		{200, `{"id":"../invalid"}`, false},
		{200, `{"request_id":"wrong-field"}`, false},
	} {
		client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})}
		_, err := submitProvider(t.Context(), client, proxy.Target{UpstreamModel: "doubao-seedance-2-5-260628", BaseURL: "https://ark.example/api/v3"}, seedanceInput())
		var rejected providerRejected
		if err == nil || errors.As(err, &rejected) != tc.rejected {
			t.Fatalf("受理错误分类: HTTP %d, %v", tc.status, err)
		}
		if tc.rejected && rejected.DiagnosticCode() != "provider_rejected_http_400" {
			t.Fatalf("拒绝状态未保留: %s", rejected.DiagnosticCode())
		}
	}
}

func TestSeedanceOpenAIVideoGateway(t *testing.T) {
	target := proxy.Target{UpstreamModel: "doubao-seedance-2-0-260128", BaseURL: "https://gateway.example/v1/videos", APIKey: "test-key"}
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		header := make(http.Header)
		status := http.StatusOK
		var body string
		if r.URL.Host == "gateway.example" && r.Header.Get("Authorization") != "Bearer test-key" {
			t.Fatal("网关请求缺少鉴权")
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			var request struct {
				Prompt   string                     `json:"prompt"`
				Seconds  string                     `json:"seconds"`
				Metadata map[string]json.RawMessage `json:"metadata"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Fatal(err)
			}
			if request.Prompt == "" || request.Seconds != "6" || string(request.Metadata["duration"]) != "6" ||
				string(request.Metadata["resolution"]) != `"720p"` || request.Metadata["output_format"] != nil {
				t.Fatalf("网关提交参数错误: %+v", request)
			}
			body = `{"id":"task-123","status":"queued"}`
		case "GET /v1/videos/task-123":
			body = `{"id":"task-123","status":"completed"}`
		case "GET /v1/videos/task-123/content":
			status = http.StatusFound
			header.Set("Location", "https://cdn.example/result.mp4")
		case "GET /result.mp4":
			if r.URL.Host != "cdn.example" || r.Header.Get("Authorization") != "" {
				t.Fatal("网关凭据传给了媒体地址")
			}
			body = "media"
		default:
			t.Fatalf("未配置的网关请求: %s %s", r.Method, r.URL.Path)
		}
		return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body))}, nil
	})}
	id, err := submitProvider(t.Context(), client, target, seedanceInput())
	if err != nil || id != "task-123" {
		t.Fatalf("网关受理结果: %s, %v", id, err)
	}
	result, err := queryProvider(t.Context(), client, target, id)
	if err != nil || result.Status != "succeeded" || !result.Gateway || result.DurationMs != 0 {
		t.Fatalf("网关查询结果: %+v, %v", result, err)
	}
	stream, size, err := providerMediaWithKey(t.Context(), client, result.URL, target.APIKey)
	if err != nil || size != 5 {
		t.Fatalf("网关成片下载失败: %d, %v", size, err)
	}
	defer stream.Close()
}
