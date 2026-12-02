package skill

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"

	"aibertai.local/backend/internal/resource"
)

// Preview only transfers file names or the first 256 KiB of one text file.
const maxPreviewText = 256 << 10
const maxPreviewIndex = 2 << 20

type previewFile struct {
	Path      string  `json:"path"`
	Size      uint64  `json:"size"`
	Language  string  `json:"language"`
	Truncated bool    `json:"truncated"`
	Content   *string `json:"content,omitempty"`
}

func (s *Service) ServePreview(w http.ResponseWriter, r *http.Request, object resource.Object) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "private, no-store")
	revision := strconv.FormatInt(object.Int("revision"), 10)
	if version := r.URL.Query().Get("version"); version != "" && version != revision {
		resource.Fail(ctx, w, resource.Conflict)
		return
	}
	release, err := s.acquire(ctx, s.reads)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer release()

	data, err := s.readArchive(ctx, object)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	hash := sha256.Sum256(data)
	corrupt := &resource.Error{Status: 502, Code: "storage_corrupted", Message: "技能包大小或摘要不一致，请重新上传"}
	if int64(len(data)) != object.Int("package_size_bytes") || hex.EncodeToString(hash[:]) != object.String("package_sha256") {
		resource.Fail(ctx, w, corrupt)
		return
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		resource.Fail(ctx, w, corrupt)
		return
	}
	root, found := archiveRoot(archive.File)
	if !found {
		resource.Fail(ctx, w, corrupt)
		return
	}
	files := []previewFile{}
	selected := r.URL.Query().Get("path")
	indexSize := 0
	for _, entry := range archive.File {
		if entry.FileInfo().IsDir() || !strings.HasPrefix(entry.Name, root) {
			continue
		}
		name := strings.TrimPrefix(entry.Name, root)
		if selected != "" && name != selected {
			continue
		}
		file := previewFile{Path: name, Size: entry.UncompressedSize64, Language: previewLanguage(name)}
		if selected != "" {
			content, err := readPreviewText(entry)
			if err != nil {
				resource.Fail(ctx, w, err)
				return
			}
			file.Content = &content
			file.Truncated = entry.UncompressedSize64 > maxPreviewText
			resource.JSON(ctx, w, http.StatusOK, file)
			return
		}
		indexSize += len(name) + 96
		if indexSize > maxPreviewIndex {
			resource.Fail(ctx, w, resource.InvalidCode("skill_preview_too_large", "技能包文件列表过大，请克隆技能后查看"))
			return
		}
		files = append(files, file)
	}
	if selected != "" {
		resource.Fail(ctx, w, resource.NotFound)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, resource.Object{"slug": object.String("id"), "version": revision, "files": files})
}

func readPreviewText(entry *zip.File) (string, error) {
	r, err := entry.Open()
	if err != nil {
		return "", err
	}
	defer r.Close()
	content, err := io.ReadAll(io.LimitReader(r, maxPreviewText))
	if err != nil {
		return "", err
	}
	if len(content) != 0 && entry.UncompressedSize64 > maxPreviewText {
		start := len(content) - 1
		for start > 0 && !utf8.RuneStart(content[start]) {
			start--
		}
		if !utf8.FullRune(content[start:]) {
			content = content[:start]
		}
	}
	if !utf8.Valid(content) || bytes.IndexByte(content, 0) >= 0 {
		return "", resource.InvalidCode("skill_preview_not_text", "此文件可随技能下载，预览仅支持 UTF-8 文本")
	}
	return string(content), nil
}

func previewLanguage(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".mdx":
		return "markdown"
	case ".py":
		return "python"
	case ".sh", ".bash":
		return "bash"
	case ".js", ".mjs":
		return "javascript"
	case ".ts", ".tsx":
		return "typescript"
	case ".json":
		return "json"
	case ".yml", ".yaml":
		return "yaml"
	default:
		return "text"
	}
}
