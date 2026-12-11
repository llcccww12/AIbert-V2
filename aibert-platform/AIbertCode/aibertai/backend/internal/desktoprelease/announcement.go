package desktoprelease

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/setting"
	"aibertai.local/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

var announcementVersion = regexp.MustCompile(`^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)

type announcementStore interface {
	Get(context.Context, string) (setting.Record, error)
	Put(context.Context, setting.Record) (setting.Record, error)
}

type announcement struct {
	Version string `json:"version"`
}

type announcedRelease struct {
	Platform string `json:"platform"`
	Version  string `json:"version"`
}

type announcementAdminView struct {
	announcement
	Available []announcedRelease `json:"available"`
}

func readAnnouncement(ctx context.Context, store announcementStore) (announcement, error) {
	record, err := store.Get(ctx, setting.DesktopUpdateAnnouncementKey)
	if errors.Is(err, setting.ErrNotFound) {
		return announcement{}, nil
	}
	if err != nil {
		return announcement{}, err
	}
	var value announcement
	if err := json.Unmarshal(record.Value, &value); err != nil {
		return announcement{}, err
	}
	return value, nil
}

func announceableReleases(dir string) []announcedRelease {
	items := make([]announcedRelease, 0, len(desktopReleasePlatforms))
	for _, platform := range desktopReleasePlatforms {
		if ready, ok := publishedInstaller(dir, platform.id); ok && validAnnouncementVersion(ready.version) {
			items = append(items, announcedRelease{Platform: platform.id, Version: ready.version})
		}
	}
	return items
}

func validAnnouncementVersion(version string) bool {
	return version != "0.0.0" && announcementVersion.MatchString(version)
}

// RegisterAnnouncements stores the operator's selection separately from the read-only release files.
func RegisterAnnouncements(public, admin chi.Router, dir string, store announcementStore) {
	path := "/desktop-update-announcement"
	admin.Get(path, func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		active, err := readAnnouncement(ctx, store)
		if err != nil {
			_ = web.InternalResponse(ctx, w)
			return
		}
		web.JSON(ctx, w, http.StatusOK, announcementAdminView{active, announceableReleases(dir)})
	})
	admin.Put(path, func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var input struct {
			Version *string `json:"version"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input); err != nil || input.Version == nil {
			web.JSON(ctx, w, http.StatusBadRequest, map[string]any{"error": web.Body(ctx, "invalid_desktop_update_announcement", "请选择已发布的桌面版本")})
			return
		}
		version := *input.Version
		available := announceableReleases(dir)
		if version != "" {
			found := false
			for _, item := range available {
				found = found || item.Version == version
			}
			if !found {
				web.JSON(ctx, w, http.StatusConflict, map[string]any{"error": web.Body(ctx, "desktop_update_release_unavailable", "该版本的安装包尚未发布")})
				return
			}
		}
		user, _ := identity.UserFromContext(ctx)
		value := announcement{Version: version}
		body, _ := json.Marshal(value)
		if _, err := store.Put(ctx, setting.Record{
			Key: setting.DesktopUpdateAnnouncementKey, Value: body, SchemaVersion: 1, UpdatedByUserID: user.ID,
		}); err != nil {
			_ = web.InternalResponse(ctx, w)
			return
		}
		web.JSON(ctx, w, http.StatusOK, announcementAdminView{value, available})
	})
	public.Get(prefix+"announcement.json", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		platform := r.URL.Query().Get("platform")
		if dir == "" || !isDesktopReleasePlatform(platform) {
			web.JSON(ctx, w, http.StatusOK, announcement{})
			return
		}
		active, err := readAnnouncement(ctx, store)
		if err != nil {
			_ = web.InternalResponse(ctx, w)
			return
		}
		if validAnnouncementVersion(active.Version) {
			if ready, ok := publishedInstaller(dir, platform); ok && ready.version == active.Version {
				web.JSON(ctx, w, http.StatusOK, active)
				return
			}
		}
		web.JSON(ctx, w, http.StatusOK, announcement{})
	})
}
