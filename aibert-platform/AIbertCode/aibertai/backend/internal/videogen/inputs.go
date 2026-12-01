package videogen

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"log/slog"

	_ "image/jpeg"

	_ "image/png"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"time"

	"aibertai.local/backend/internal/model"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/videogen/sqlc"
	"github.com/jackc/pgx/v5"
)

const maxImageInputBytes = 10 << 20
const maxInputPixels = 25_000_000

var fileIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type InputFile struct {
	FileID    string    `json:"file_id"`
	MIMEType  string    `json:"mime_type"`
	Width     int       `json:"width"`
	Height    int       `json:"height"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (s *Service) Upload(ctx context.Context, userID string, data []byte) (InputFile, error) {
	if userID == "" || len(data) < 1 || len(data) > model.MaxVideoReferenceBytes {
		return InputFile{}, resource.Invalid("视频参考素材大小无效")
	}
	mime := http.DetectContentType(data)
	var config image.Config
	var format string
	switch {
	case mime == "audio/wave":
		mime, format = "audio/wav", "wav"
	case mime == "audio/mpeg" || isMP3Frame(data):
		mime, format = "audio/mpeg", "mp3"
	case len(data) >= 12 && string(data[4:8]) == "ftyp" && string(data[8:12]) != "qt  ":
		info, err := inspectMP4(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			return InputFile{}, resource.Invalid("参考视频必须为有效的 MP4 文件")
		}
		if info.DurationMs < 2000 || info.DurationMs > 15000 {
			return InputFile{}, resource.Invalid("参考视频时长须为 2–15 秒")
		}
		mime, format = "video/mp4", "mp4"
		config.Width, config.Height = info.Width, info.Height
	case mime == "image/png" || mime == "image/jpeg":
		if len(data) > maxImageInputBytes {
			return InputFile{}, &resource.Error{Status: http.StatusRequestEntityTooLarge, Code: "video_input_too_large", Message: "视频参考图超过 10 MiB"}
		}
		var err error
		config, format, err = image.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width < 1 || config.Height < 1 || int64(config.Width)*int64(config.Height) > maxInputPixels {
			return InputFile{}, resource.Invalid("视频参考图像素无效")
		}
	default:
		return InputFile{}, resource.Invalid("参考素材须为 PNG、JPEG、WAV、MP3 或 MP4")
	}
	if strings.HasPrefix(mime, "audio/") && len(data) > model.MaxVideoReferenceAudioBytes {
		return InputFile{}, &resource.Error{Status: http.StatusRequestEntityTooLarge, Code: "video_input_too_large", Message: "参考音频超过 15 MB"}
	}
	id := resource.ID()
	key := fmt.Sprintf("video-inputs/%s/%s.%s", userID, id, format)
	if err := s.storage.Put(ctx, key, data, mime); err != nil {
		return InputFile{}, err
	}
	expiry := time.Now().Add(24 * time.Hour)
	digest := sha256.Sum256(data)
	err := sqlc.New(s.pool).InsertVideoInput(ctx, sqlc.InsertVideoInputParams{
		ID: id, UserID: userID, ObjectKey: key, MimeType: mime,
		Width: int32(config.Width), Height: int32(config.Height), ByteSize: int64(len(data)),
		Sha256: hex.EncodeToString(digest[:]), ExpiresAt: expiry,
	})
	if err != nil {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := s.storage.Delete(cleanup, key); err != nil {
			slog.Error("清理存储对象失败", "module", "videogen", "operation", "Upload", "error", err)
		}
		return InputFile{}, err
	}
	return InputFile{FileID: id, MIMEType: mime, Width: config.Width, Height: config.Height, ExpiresAt: expiry}, nil
}

func isMP3Frame(data []byte) bool {
	// MP3 without an ID3 tag starts with an MPEG Layer III frame header.
	return len(data) >= 4 && data[0] == 0xff && data[1]&0xe6 == 0xe2 &&
		data[1]&0x18 != 0x08 && data[2]&0xf0 != 0xf0 && data[2]&0x0c != 0x0c
}

func (s *Service) loadInput(ctx context.Context, userID string, ref Reference, spec model.VideoReferenceSpec) (Reference, error) {
	if !fileIDPattern.MatchString(ref.FileID) {
		return Reference{}, resource.Invalid("参考素材 file_id 无效")
	}
	row, err := sqlc.New(s.pool).VideoInputOwned(ctx, sqlc.VideoInputOwnedParams{ID: ref.FileID, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return Reference{}, resource.NotFound
	}
	if err != nil {
		return Reference{}, err
	}
	if row.ByteSize < 1 || uint64(row.ByteSize) > spec.MaxBytes || !stringIn(spec.MIME, row.MimeType) || int(row.Width) < int(spec.MinWidth) ||
		spec.MaxWidth != 0 && row.Width > int32(spec.MaxWidth) || int(row.Height) < int(spec.MinHeight) ||
		spec.MaxHeight != 0 && row.Height > int32(spec.MaxHeight) {
		return Reference{}, resource.Invalid("参考素材大小、尺寸或格式不符合模型能力")
	}
	if spec.MinAspectRatio != "" || spec.MaxAspectRatio != "" {
		if !validImageRatio(int(row.Width), int(row.Height), spec.MinAspectRatio, spec.MaxAspectRatio) {
			return Reference{}, resource.Invalid("参考图宽高比超出模型能力")
		}
	}
	body, err := s.storage.Get(ctx, row.ObjectKey)
	if err != nil {
		return Reference{}, err
	}
	defer func() {
		if err := body.Close(); err != nil {
			slog.Error("关闭资源失败", "module", "videogen", "operation", "loadInput", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(body, row.ByteSize+1))
	if err != nil || len(data) != int(row.ByteSize) {
		if err != nil {
			slog.WarnContext(ctx, "操作失败", "module", "videogen", "operation", "loadInput", "error", err)
		}
		return Reference{}, errors.New("参考素材读取或大小校验失败")
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != row.Sha256 {
		return Reference{}, errors.New("参考素材内容校验失败")
	}
	ref.Data, ref.MIMEType = data, row.MimeType
	return ref, nil
}

func validImageRatio(width, height int, minText, maxText string) bool {
	if height <= 0 {
		return false
	}
	ratio := new(big.Rat).SetFrac64(int64(width), int64(height))
	if minText != "" {
		min, ok := new(big.Rat).SetString(minText)
		if !ok || ratio.Cmp(min) < 0 {
			return false
		}
	}
	if maxText != "" {
		max, ok := new(big.Rat).SetString(maxText)
		if !ok || ratio.Cmp(max) > 0 {
			return false
		}
	}
	return true
}

func stringIn(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
