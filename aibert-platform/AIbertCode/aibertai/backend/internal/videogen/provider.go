package videogen

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"image/png"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"aibertai.local/backend/internal/model"
	"aibertai.local/backend/internal/proxy"
)

type Reference struct {
	Role      string `json:"role"`
	FileID    string `json:"file_id"`
	MIMEType  string `json:"-"`
	Data      []byte `json:"-"`
	SourceURL string `json:"-"`
}

type GenerateInput struct {
	Model      string                     `json:"model"`
	Mode       model.VideoMode            `json:"mode"`
	Prompt     string                     `json:"prompt"`
	Params     map[string]json.RawMessage `json:"params"`
	References []Reference                `json:"references,omitempty"`
}

type providerRejected struct {
	status int
}

func (e providerRejected) Error() string {
	return fmt.Sprintf("视频供应商拒绝请求: HTTP %d", e.status)
}

func (e providerRejected) DiagnosticCode() string {
	return fmt.Sprintf("provider_rejected_http_%d", e.status)
}

type providerResult struct {
	Status     string
	JobID      string
	URL        string
	DirectURL  string
	DurationMs int64
	Gateway    bool
}

// A full /v1/videos URL opts into the OpenAI-compatible gateway contract.
func seedanceVideoGateway(target proxy.Target) bool {
	return (target.UpstreamModel == "doubao-seedance-2-0-260128" ||
		target.UpstreamModel == "doubao-seedance-2-5-260628") &&
		strings.HasSuffix(strings.TrimRight(target.BaseURL, "/"), "/v1/videos")
}

func submitProvider(ctx context.Context, client *http.Client, target proxy.Target, input GenerateInput) (string, error) {
	seconds, err := model.VideoDuration(input.Params)
	if err != nil {
		return "", err
	}
	resolution := model.VideoResolution(input.Params)
	var ratio string
	if err := json.Unmarshal(input.Params["aspect_ratio"], &ratio); err != nil {
		return "", err
	}
	base := target.BaseURL
	gateway := seedanceVideoGateway(target)
	var endpoint string
	var body any
	switch target.UpstreamModel {
	case "grok-imagine-video-1.5":
		endpoint = "/v1/videos/generations"
		request := map[string]any{"model": target.UpstreamModel, "prompt": input.Prompt, "duration": seconds, "resolution": resolution}
		if ratio != "adaptive" {
			request["aspect_ratio"] = ratio
		}
		images := make([]map[string]string, 0, len(input.References))
		for _, ref := range input.References {
			uri := "data:" + ref.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(ref.Data)
			if ref.Role == "first_frame" {
				request["image"] = map[string]string{"url": uri}
			} else {
				images = append(images, map[string]string{"url": uri})
			}
		}
		if len(images) > 0 {
			request["reference_images"] = images
		}
		body = request
	case "MiniMax-H3", "doubao-seedance-2-0-260128", "doubao-seedance-2-5-260628":
		endpoint = "/v2/video_generation"
		content := make([]map[string]any, 0, len(input.References)+1)
		if input.Prompt != "" {
			content = append(content, map[string]any{"type": "text", "text": input.Prompt})
		}
		for _, ref := range input.References {
			if gateway && ref.Role == "first_frame" {
				ref = compactGatewayFirstFrame(ref)
			}
			uri := ref.SourceURL
			mediaType := "image_url"
			if ref.Role != "reference_video" {
				uri = "data:" + ref.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(ref.Data)
			}
			switch ref.Role {
			case "reference_video":
				mediaType = "video_url"
			case "reference_audio":
				mediaType = "audio_url"
				if ref.MIMEType == "audio/mpeg" {
					uri = strings.Replace(uri, "data:audio/mpeg;", "data:audio/mp3;", 1)
				}
			}
			content = append(content, map[string]any{"type": mediaType, "role": ref.Role, mediaType: map[string]string{"url": uri}})
		}
		request := map[string]any{"model": target.UpstreamModel, "content": content, "duration": seconds, "resolution": resolution, "ratio": ratio}
		if target.UpstreamModel != "MiniMax-H3" {
			endpoint = "/contents/generations/tasks"
			var audio bool
			if err := json.Unmarshal(input.Params["generate_audio"], &audio); err != nil {
				slog.WarnContext(ctx, "操作失败", "module", "videogen", "operation", "submitProvider", "error", err)
				return "", errors.New("视频音频开关无效")
			}
			request["generate_audio"] = audio
			if target.UpstreamModel == "doubao-seedance-2-5-260628" {
				request["output_format"] = "mp4"
				if input.Mode == model.VideoReferenceImageToVideo {
					request["omni_reference_task_type"] = "reference"
				}
			}
		}
		body = request
		if gateway {
			base = strings.TrimSuffix(strings.TrimRight(base, "/"), "/videos")
			endpoint = "/videos"
			delete(request, "model")
			body = map[string]any{"model": target.UpstreamModel, "prompt": input.Prompt,
				"seconds": strconv.FormatInt(seconds, 10), "metadata": request}
		}
	case "agnes-video-2.5", "agnes-video-2.5-flash":
		mode := "text"
		if input.Mode == model.VideoImageToVideo || input.Mode == model.VideoFirstLastToVideo {
			mode = "keyframe"
		} else if input.Mode == model.VideoReferenceImageToVideo {
			mode = "reference"
		}
		request := map[string]any{
			"model": target.UpstreamModel, "prompt": input.Prompt, "seconds": strconv.FormatInt(seconds, 10),
			"mode": mode, "size": resolution, "aspect_ratio": ratio,
		}
		if mode == "keyframe" {
			for _, ref := range input.References {
				uri := "data:" + ref.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(ref.Data)
				if ref.Role == "first_frame" {
					request["first_frame"] = uri
				} else if ref.Role == "last_frame" {
					request["last_frame"] = uri
				}
			}
		} else if mode == "reference" {
			images := make([]string, 0, len(input.References))
			for _, ref := range input.References {
				uri := "data:" + ref.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(ref.Data)
				images = append(images, uri)
			}
			request["images"] = images
		}
		endpoint = "/videos"
		body = request
	default:
		return "", errors.New("视频供应商型号不受支持")
	}
	content, status, err := providerJSON(ctx, client, http.MethodPost, base, endpoint, target.APIKey, body)
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		if status >= 400 && status < 500 && status != http.StatusTooManyRequests {
			return "", providerRejected{status: status}
		}
		return "", fmt.Errorf("视频供应商受理结果未知: HTTP %d", status)
	}
	var response struct {
		ID        string `json:"id"`
		VideoID   string `json:"video_id"`
		RequestID string `json:"request_id"`
		TaskID    string `json:"task_id"`
		BaseResp  struct {
			StatusCode int `json:"status_code"`
		} `json:"base_resp"`
	}
	if json.Unmarshal(content, &response) != nil || response.BaseResp.StatusCode != 0 {
		return "", errors.New("视频供应商受理响应无效")
	}
	id := response.ID
	switch target.UpstreamModel {
	case "grok-imagine-video-1.5":
		id = response.RequestID
	case "MiniMax-H3":
		id = response.TaskID
	case "agnes-video-2.5", "agnes-video-2.5-flash":
		if response.VideoID != "" {
			id = response.VideoID
		} else if response.TaskID != "" {
			id = response.TaskID
		}
	}
	if _, err := providerTaskPath(id); err != nil {
		return "", err
	}
	return id, nil
}

// The gateway receives the image inline. Keep the original asset and pixel
// dimensions, but avoid forwarding multi-megabyte opaque PNGs as base64.
func compactGatewayFirstFrame(ref Reference) Reference {
	if ref.MIMEType != "image/png" || len(ref.Data) <= 1<<20 {
		return ref
	}
	frame, err := png.Decode(bytes.NewReader(ref.Data))
	if err != nil {
		return ref
	}
	opaque, ok := frame.(interface{ Opaque() bool })
	if !ok || !opaque.Opaque() {
		return ref
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, frame, &jpeg.Options{Quality: 90}); err == nil && encoded.Len() < len(ref.Data) {
		ref.MIMEType, ref.Data = "image/jpeg", encoded.Bytes()
	}
	return ref
}

func queryProvider(ctx context.Context, client *http.Client, target proxy.Target, id string) (providerResult, error) {
	path, err := providerTaskPath(id)
	if err != nil {
		return providerResult{}, err
	}
	var endpoint string
	var provider model.Provider
	switch target.UpstreamModel {
	case "grok-imagine-video-1.5":
		provider, endpoint = model.ProviderXAI, "/v1/videos/"+path
	case "MiniMax-H3":
		provider, endpoint = model.ProviderMiniMax, "/v2/query/video_generation/"+path
	case "doubao-seedance-2-0-260128", "doubao-seedance-2-5-260628":
		provider, endpoint = model.ProviderVolcengine, "/contents/generations/tasks/"+path
	case "agnes-video-2.5", "agnes-video-2.5-flash":
		provider, endpoint = model.ProviderAgnes, "/agnesapi?video_id="+url.QueryEscape(id)+"&model_name="+url.QueryEscape(target.UpstreamModel)
	default:
		return providerResult{}, errors.New("视频供应商型号不受支持")
	}
	queryTarget := target
	gateway := seedanceVideoGateway(target)
	if gateway {
		queryTarget.BaseURL = strings.TrimSuffix(strings.TrimRight(target.BaseURL, "/"), "/videos")
		endpoint = "/videos/" + path
	}
	if target.UpstreamModel == "agnes-video-2.5" || target.UpstreamModel == "agnes-video-2.5-flash" {
		base := strings.TrimRight(target.BaseURL, "/")
		if strings.HasSuffix(base, "/v1") {
			queryTarget.BaseURL = strings.TrimSuffix(base, "/v1")
		}
	}
	content, code, err := providerJSON(ctx, client, http.MethodGet, queryTarget.BaseURL, endpoint, target.APIKey, nil)
	if err != nil {
		return providerResult{}, err
	}
	if code < 200 || code >= 300 {
		return providerResult{}, fmt.Errorf("视频供应商查询失败: HTTP %d", code)
	}
	var response struct {
		Status   string      `json:"status"`
		Duration json.Number `json:"duration"`
		Content  struct {
			URL string `json:"video_url"`
		} `json:"content"`
		Video struct {
			URL      string      `json:"url"`
			Duration json.Number `json:"duration"`
		} `json:"video"`
		Task struct {
			Status  string `json:"status"`
			Content struct {
				URL string `json:"url"`
			} `json:"content"`
			Duration json.Number `json:"duration"`
		} `json:"task"`
		URL      string      `json:"url"`
		Seconds  json.Number `json:"seconds"`
		Metadata struct {
			Duration json.Number `json:"duration"`
			URL      string      `json:"url"`
		} `json:"metadata"`
		BaseResp struct {
			StatusCode int `json:"status_code"`
		} `json:"base_resp"`
	}
	if json.Unmarshal(content, &response) != nil || response.BaseResp.StatusCode != 0 {
		return providerResult{}, errors.New("视频供应商查询响应无效")
	}
	result := providerResult{JobID: id, Status: strings.ToLower(response.Status), URL: response.Video.URL}
	value := response.Video.Duration
	if target.UpstreamModel == "MiniMax-H3" {
		result.Status, result.URL, value = strings.ToLower(response.Task.Status), response.Task.Content.URL, response.Task.Duration
	} else if target.UpstreamModel == "agnes-video-2.5" || target.UpstreamModel == "agnes-video-2.5-flash" {
		result.Status, result.URL, value = strings.ToLower(response.Status), response.URL, response.Seconds
	} else if provider == model.ProviderVolcengine {
		result.URL, value = response.Content.URL, response.Duration
	}
	if gateway {
		result.Gateway = true
		if value == "" {
			value = response.Metadata.Duration
		}
		if value == "" {
			value = response.Seconds
		}
	}
	switch result.Status {
	case "done", "succeeded", "completed", "success":
		cap, err := model.VideoCapabilitiesFor(provider, target.UpstreamModel)
		if err != nil {
			return providerResult{}, err
		}
		maxSeconds, err := model.VideoMaxDuration(cap)
		if err != nil {
			return providerResult{}, err
		}
		result.Status = "succeeded"
		if gateway {
			result.URL, err = providerURL(queryTarget.BaseURL, endpoint+"/content")
			if err != nil {
				return providerResult{}, err
			}
			if address, parseErr := url.Parse(response.Metadata.URL); parseErr == nil &&
				address.Scheme == "https" && address.Hostname() != "" && address.User == nil &&
				address.Fragment == "" && address.String() != result.URL {
				result.DirectURL = address.String()
			}
		}
		if value != "" || !gateway {
			result.DurationMs, err = durationMillis(value, maxSeconds)
		}
		if err != nil || result.URL == "" {
			if err != nil {
				slog.WarnContext(ctx, "操作失败", "module", "videogen", "operation", "queryProvider", "error", err)
			}
			return providerResult{}, errors.New("视频供应商未提供可验证的结果")
		}
	case "failed", "expired", "cancelled", "failure":
		result.Status = "failed"
	case "pending", "queued", "processing", "in_progress", "running", "created", "submitted", "not_start":
		result.Status = "running"
	default:
		return providerResult{}, errors.New("视频供应商状态未知")
	}
	return result, nil
}
