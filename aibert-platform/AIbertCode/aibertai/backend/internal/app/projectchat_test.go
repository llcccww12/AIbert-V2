package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// Integration: exercise the real mounted chat and material routes using the same bearer
// middleware and shared schema. Separate module tests cannot detect a shadowed material route.
func TestPrivateProjectChatRoutes(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	for _, user := range []string{"owner", "colleague"} {
		id := resource.ID()
		if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email) VALUES($1,$2,$3)`, id, user, user+"@project.example.test"); err != nil {
			t.Fatal(err)
		}
		hash := sha256.Sum256([]byte(user))
		if _, err := pool.Exec(ctx, `INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
			VALUES($1,'test',$2,$3,now()+interval '1 hour',now()+interval '2 hours')`, id, hex.EncodeToString(hash[:]), "project-refresh-"+user); err != nil {
			t.Fatal(err)
		}
	}
	router := chi.NewRouter()
	registerProjectChat(router, pool, identity.NewService(pool, nil, "https://project.example.test"), chatAttachmentStorage{})
	call := func(method, path, who string, body any, code int) *httptest.ResponseRecorder {
		t.Helper()
		var request *http.Request
		if file, ok := body.(chatAttachmentUpload); ok {
			request = httptest.NewRequest(method, "/api/v1/project-chat/v1"+path, bytes.NewReader(file.data))
			request.Header.Set("Content-Type", "application/octet-stream")
			request.Header.Set("X-Project-Filename", url.PathEscape(file.name))
			request.Header.Set("X-Chat-Operation", file.operation)
		} else {
			data, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			request = httptest.NewRequest(method, "/api/v1/project-chat/v1"+path, bytes.NewReader(data))
			request.Header.Set("Content-Type", "application/json")
		}
		if who != "" {
			request.Header.Set("Authorization", "Bearer "+who)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != code {
			t.Fatalf("%s %s: status %d, expected %d. %s", method, path, response.Code, code, response.Body.String())
		}
		return response
	}
	result := func(response *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		var value map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	call(http.MethodGet, "/me", "", nil, 401)
	created := result(call(http.MethodPost, "/conversations", "owner", map[string]any{
		"operationId": "create-project", "kind": "group", "name": "Release plan", "participants": []string{},
	}, 200))
	id, ok := created["id"].(string)
	if !ok || id == "" {
		t.Fatalf("missing room ID: %v", created)
	}
	room := "/conversations/" + id
	material := map[string]string{"title": "Release decision", "body": "Run validation before release."}
	call(http.MethodGet, room+"/materials", "colleague", nil, 404)
	call(http.MethodPost, room+"/materials", "owner", material, 201)
	invitation := result(call(http.MethodPost, room+"/invite-links", "owner", map[string]string{"operationId": "invite-project"}, 200))
	call(http.MethodPost, "/invite-links/accept", "colleague", map[string]any{"operationId": "accept-project", "token": invitation["token"]}, 200)
	call(http.MethodPost, room+"/messages", "colleague", map[string]any{
		"operationId": "message-project", "content": []map[string]string{{"type": "text", "text": "Ready for review"}}, "mentions": []string{},
	}, 200)
	if response := call(http.MethodGet, room+"/messages", "owner", nil, 200); !bytes.Contains(response.Body.Bytes(), []byte("Ready for review")) {
		t.Fatalf("persisted message missing: %s", response.Body.String())
	}
	materials := result(call(http.MethodGet, room+"/materials", "colleague", nil, 200))
	if materials["canManage"] != false || len(materials["materials"].([]any)) != 1 {
		t.Fatalf("wrong colleague material grants: %v", materials)
	}
	call(http.MethodPost, room+"/materials", "colleague", material, 403)

	// Integration: the actual mount and OAuth middleware previously accepted only text.
	// Verify that a member's raw bytes become visible only through a committed message
	// and that the same media URLs fail again after membership is revoked.
	me := result(call(http.MethodGet, "/me", "colleague", nil, 200))
	if me["capabilities"].(map[string]any)["projectAttachments"] != float64(1) {
		t.Fatal("client cannot discover project attachments")
	}
	var bitmap bytes.Buffer
	if err := png.Encode(&bitmap, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	picture := chatAttachmentUpload{"截图.png", "upload-project-picture", bitmap.Bytes()}
	file := chatAttachmentUpload{"notes.txt", "upload-project-file", []byte("Release notes")}
	media := room + "/media"
	pictureID := result(call(http.MethodPost, media, "colleague", picture, 200))["id"].(string)
	fileID := result(call(http.MethodPost, media, "colleague", file, 200))["id"].(string)
	if result(call(http.MethodPost, media, "colleague", picture, 200))["id"] != pictureID {
		t.Fatal("upload retry should reuse the same receipt")
	}
	call(http.MethodPost, media, "colleague", chatAttachmentUpload{picture.name, picture.operation, file.data}, 409)
	call(http.MethodGet, media+"/"+pictureID, "owner", nil, 404)
	call(http.MethodGet, media+"/"+pictureID+"/content", "colleague", nil, 404)
	post := map[string]any{"operationId": "message-project-attachments", "content": []map[string]string{
		{"type": "media", "mediaId": pictureID, "caption": "untrusted.png"},
		{"type": "media", "mediaId": fileID},
	}}
	call(http.MethodPost, room+"/messages", "owner", post, 400)
	messageID := result(call(http.MethodPost, room+"/messages", "colleague", post, 200))["id"].(string)
	if result(call(http.MethodPost, room+"/messages", "colleague", post, 200))["id"] != messageID {
		t.Fatal("message retry must not try to bind its files twice")
	}
	history := call(http.MethodGet, room+"/messages/"+messageID, "owner", nil, 200)
	if !bytes.Contains(history.Body.Bytes(), []byte(picture.name)) || bytes.Contains(history.Body.Bytes(), []byte("untrusted.png")) {
		t.Fatalf("history must show the canonical upload name: %s", history.Body)
	}
	for _, check := range []struct {
		id, mime string
		upload   chatAttachmentUpload
	}{
		{pictureID, "image/png", picture},
		{fileID, "application/octet-stream", file},
	} {
		path := media + "/" + check.id
		meta := result(call(http.MethodGet, path, "owner", nil, 200))
		if meta["name"] != check.upload.name || meta["type"] != check.mime || meta["size"] != float64(len(check.upload.data)) {
			t.Fatalf("unexpected attachment metadata: %v", meta)
		}
		download := call(http.MethodGet, path+"/content", "owner", nil, 200)
		if !bytes.Equal(download.Body.Bytes(), check.upload.data) || download.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("download did not return the original bytes privately")
		}
	}
	call(http.MethodGet, media+"/"+fileID+"/content", "", nil, 401)
	wrongRoom := result(call(http.MethodPost, "/conversations", "owner", map[string]any{
		"operationId": "unrelated-project", "kind": "group", "name": "Another project",
	}, 200))["id"].(string)
	call(http.MethodGet, "/conversations/"+wrongRoom+"/media/"+fileID+"/content", "owner", nil, 404)
	call(http.MethodPost, room+"/members", "owner", map[string]any{
		"action": "remove", "actorId": me["actor"].(map[string]any)["id"],
	}, 200)
	call(http.MethodPost, media, "colleague", file, 404)
	call(http.MethodGet, media+"/"+fileID, "colleague", nil, 404)
	call(http.MethodGet, media+"/"+fileID+"/content", "colleague", nil, 404)

	// Integration: the real router used to reject transfer and dissolution.
	// Ownership, write access and historical reads must follow the same room state.
	lifecycleCreate := map[string]string{"operationId": "create-lifecycle-group", "kind": "group", "name": "Lifecycle"}
	lifecycleID := result(call(http.MethodPost, "/conversations", "owner", lifecycleCreate, 200))["id"].(string)
	lifecycle := "/conversations/" + lifecycleID
	invite := result(call(http.MethodPost, lifecycle+"/invite-links", "owner", map[string]string{"operationId": "invite-lifecycle-member"}, 200))
	call(http.MethodPost, "/invite-links/accept", "colleague", map[string]any{"operationId": "join-lifecycle-group", "token": invite["token"]}, 200)
	colleagueID := me["actor"].(map[string]any)["id"].(string)
	ownerID := result(call(http.MethodGet, "/me", "owner", nil, 200))["actor"].(map[string]any)["id"].(string)
	revisionOf := func(roomPath, user string) any {
		return result(call(http.MethodGet, roomPath+"/snapshot", user, nil, 200))["room"].(map[string]any)["revision"]
	}
	transfer := map[string]any{"actorId": colleagueID, "operationId": "transfer-lifecycle-group", "expectedRevision": revisionOf(lifecycle, "owner")}
	call(http.MethodPost, lifecycle+"/transfer", "colleague", transfer, 403)
	companionID := result(call(http.MethodPost, "/actors", "owner", map[string]string{
		"kind": "bot", "name": "Project companion", "externalId": "lifecycle-companion", "operationId": "create-lifecycle-companion",
	}, 200))["id"].(string)
	call(http.MethodPost, lifecycle+"/members", "owner", map[string]string{"action": "invite", "actorId": companionID}, 200)
	call(http.MethodPost, lifecycle+"/transfer", "owner", transfer, 409)
	transfer["expectedRevision"] = revisionOf(lifecycle, "owner")
	call(http.MethodPost, lifecycle+"/transfer", "owner", map[string]any{
		"actorId": companionID, "operationId": "transfer-to-companion", "expectedRevision": transfer["expectedRevision"],
	}, 400)
	call(http.MethodPost, lifecycle+"/transfer", "owner", transfer, 200)
	call(http.MethodPost, "/invite-links/preview", "owner", map[string]any{"token": invite["token"]}, 404)
	if got := result(call(http.MethodPost, "/conversations", "owner", lifecycleCreate, 200))["id"]; got != lifecycleID {
		t.Fatal("transferring ownership invalidated the original create receipt")
	}
	if got := result(call(http.MethodPost, "/conversations", "colleague", lifecycleCreate, 200))["id"]; got == lifecycleID {
		t.Fatal("one account's creation operation matched another account")
	}
	currentRoom := func() map[string]any {
		return result(call(http.MethodGet, lifecycle+"/snapshot", "colleague", nil, 200))["room"].(map[string]any)
	}
	archive := map[string]any{"expectedRevision": currentRoom()["revision"], "archived": true}
	call(http.MethodPatch, lifecycle, "owner", archive, 403)
	call(http.MethodPatch, lifecycle, "colleague", archive, 200)
	var rooms []map[string]any
	if err := json.Unmarshal(call(http.MethodGet, "/conversations", "owner", nil, 200).Body.Bytes(), &rooms); err != nil {
		t.Fatal(err)
	}
	seenArchives := false
	for _, item := range rooms {
		if item["id"] == lifecycleID && item["archived"] == true {
			seenArchives = true
		}
	}
	if !seenArchives {
		t.Fatal("member cannot find the archived group in their list")
	}
	call(http.MethodPatch, lifecycle, "colleague", map[string]any{"expectedRevision": currentRoom()["revision"], "archived": false}, 200)
	chatMessage := map[string]any{"operationId": "post-before-dissolution", "content": []map[string]string{
		{"type": "text", "text": "Retained history"},
	}, "mentions": []string{companionID}}
	call(http.MethodPost, lifecycle+"/messages", "owner", chatMessage, 200)
	newInvite := result(call(http.MethodPost, lifecycle+"/invite-links", "colleague", map[string]string{"operationId": "invite-after-transfer"}, 200))
	before := currentRoom()
	dismiss := map[string]any{"expectedRevision": before["revision"], "operationId": "dissolve-lifecycle-group"}
	call(http.MethodPost, lifecycle+"/dissolve", "owner", dismiss, 403)
	call(http.MethodPost, lifecycle+"/dissolve", "colleague", map[string]any{"expectedRevision": 1, "operationId": "stale-lifecycle-dissolve"}, 409)
	dismissed := result(call(http.MethodPost, lifecycle+"/dissolve", "colleague", dismiss, 200))
	replayed := result(call(http.MethodPost, lifecycle+"/dissolve", "colleague", dismiss, 200))
	if dismissed["dissolvedAt"] == nil || dismissed["dissolvedBy"] != colleagueID || dismissed["dissolvedAt"] != replayed["dissolvedAt"] {
		t.Fatal("dissolution did not seal and return the same terminal receipt")
	}
	changes := call(http.MethodGet, "/changes?scope=conversation:"+lifecycleID+"&after="+before["head"].(string), "owner", nil, 200)
	if !bytes.Contains(changes.Body.Bytes(), []byte("dissolvedAt")) {
		t.Fatal("a subscribed member cannot observe dissolution")
	}
	call(http.MethodPatch, lifecycle, "colleague", map[string]any{"expectedRevision": dismissed["revision"], "archived": false}, 409)
	call(http.MethodPost, "/invite-links/accept", "owner", map[string]any{"operationId": "cannot-rejoin-dissolved", "token": newInvite["token"]}, 404)
	chatMessage["operationId"] = "post-after-dissolution"
	call(http.MethodPost, lifecycle+"/messages", "owner", chatMessage, 409)
	if response := call(http.MethodGet, lifecycle+"/messages", "owner", nil, 200); !bytes.Contains(response.Body.Bytes(), []byte("Retained history")) {
		t.Fatal("dissolution did not preserve message history for existing members")
	}
	var cancelled bool
	if err := pool.QueryRow(ctx, "SELECT status = 'cancelled' FROM project_chat_executions WHERE group_id = $1", lifecycleID).Scan(&cancelled); err != nil || !cancelled {
		t.Fatalf("dissolution did not settle queued companion work: %v", err)
	}
	exitGroup := result(call(http.MethodPost, "/conversations", "owner", map[string]string{
		"operationId": "create-group-for-owner-exit", "kind": "group", "name": "Former owner leaves",
	}, 200))["id"].(string)
	exitRoom := "/conversations/" + exitGroup
	exitInvite := result(call(http.MethodPost, exitRoom+"/invite-links", "owner", map[string]string{"operationId": "invite-group-for-owner-exit"}, 200))
	call(http.MethodPost, "/invite-links/accept", "colleague", map[string]any{"operationId": "join-group-for-owner-exit", "token": exitInvite["token"]}, 200)
	transfer["expectedRevision"] = revisionOf(exitRoom, "owner")
	call(http.MethodPost, exitRoom+"/transfer", "owner", transfer, 200)
	call(http.MethodPost, exitRoom+"/members", "owner", map[string]string{"action": "leave", "actorId": ownerID}, 200)
	call(http.MethodGet, exitRoom+"/snapshot", "owner", nil, 404)
}

type chatAttachmentUpload struct {
	name, operation string
	data            []byte
}

type chatAttachmentStorage map[string][]byte

func (s chatAttachmentStorage) Put(_ context.Context, key string, data []byte, _ string) error {
	s[key] = bytes.Clone(data)
	return nil
}

func (s chatAttachmentStorage) Get(_ context.Context, key string) (io.ReadCloser, error) {
	if data, ok := s[key]; ok {
		return io.NopCloser(bytes.NewReader(data)), nil
	}
	return nil, fmt.Errorf("missing object %s", key)
}

func (s chatAttachmentStorage) Delete(_ context.Context, key string) error {
	delete(s, key)
	return nil
}

func (s chatAttachmentStorage) Ping(context.Context) error { return nil }
