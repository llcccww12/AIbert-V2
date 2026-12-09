package relay

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/go-chi/chi/v5"
)

// Integration: the real Go route only signs purpose-scoped display cards for
// bound devices. Relay verifier tests cannot detect a missing or widened issuer.
func TestEnterpriseProviderShareIdentity(t *testing.T) {
	f := newFixture(t)
	handler := chi.NewRouter()
	if err := f.s.RegisterSharedTasks(handler, "http://127.0.0.1:1", strings.Repeat("test", 8),
		func(context.Context, string, string, string, string) (bool, error) { return false, nil }); err != nil {
		t.Fatal(err)
	}
	nonce := strings.Repeat("a", 64)
	call := func(token, purpose string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/provider-share-identity",
			strings.NewReader(`{"purpose":"`+purpose+`","nonce":"`+nonce+`"}`))
		req.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		return response
	}
	if response := call(f.token, "share-link"); response.Code != http.StatusForbidden {
		t.Fatalf("unbound device got status %d", response.Code)
	}

	token, grant := f.mint(t, f.user, []string{"device:bind", "session:report"})
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	machine := uuid.New().String()
	ws, ready := f.handshakeAt(t, Hello{
		Type: "hello", TunnelVersion: 1, ChannelKind: "control", Intent: "bind_identity",
		MachineID: machine, BootID: uuid.New().String(), ExecutionPublicKey: base64.RawURLEncoding.EncodeToString(public),
		DisplayName: "Sharing identity test", Platform: "macos", Arch: "arm64", DeploymentMode: "desktop_managed",
		Protocols: map[string][]int{"acp": {1}, "runtime_api": {1}},
	}, private, "channel_kind=control&tunnel_version=1&presence=1", token)
	defer ws.CloseNow()
	if !ready.Bound {
		t.Fatal("test device failed to bind")
	}
	if response := call(token, "network-session"); response.Code != http.StatusBadRequest {
		t.Fatalf("display-card endpoint accepted a network identity purpose: %d", response.Code)
	}
	response := call(token, "share-link")
	if response.Code != http.StatusOK {
		t.Fatalf("bound device failed to get its sharing card: %d", response.Code)
	}
	var envelope struct{ Card string }
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(envelope.Card, ".")
	if len(parts) != 3 {
		t.Fatal("sharing card is not a JWT")
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(f.s.key.Public().(ed25519.PublicKey), []byte(parts[0]+"."+parts[1]), signature) {
		t.Fatal("sharing card signature is invalid")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims map[string]any
	if err := json.Unmarshal(payload, &claims); err != nil {
		t.Fatal(err)
	}
	for key, expected := range map[string]string{"sub": f.user, "device": machine, "aud": "aibert-provider-share",
		"purpose": "share-link", "nonce": nonce, "name": "中转测试"} {
		if claims[key] != expected {
			t.Errorf("sharing card claim %s is incorrect", key)
		}
	}

	// Exercise the real identity route with a hardware-bound account credential.
	approveAt := time.Now().Add(-time.Second).UnixMilli()
	proof := agentNetRecoveryProof{ApprovedAt: approveAt, SigningKey: strings.Repeat("a", 43), TransportKey: strings.Repeat("b", 43)}
	payload, err = json.Marshal([]any{"aibert-agent-net/device-recovery/1", f.s.config.PublicURL, f.user, machine, grant,
		proof.SigningKey, proof.TransportKey, proof.ApprovedAt})
	if err != nil {
		t.Fatal(err)
	}
	proof.Signature = base64.RawURLEncoding.EncodeToString(ed25519.Sign(private, payload))
	recover := func(access string, proof agentNetRecoveryProof) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(map[string]any{"recovery": proof})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/shared-task-identity", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+access)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		return response
	}
	recovery := recover(token, proof)
	var rotation struct{ RecoveryApprovedAt int64 }
	if recovery.Code != http.StatusOK || json.Unmarshal(recovery.Body.Bytes(), &rotation) != nil || rotation.RecoveryApprovedAt != approveAt {
		t.Fatalf("valid device proof was refused, status=%d", recovery.Code)
	}
	if result := recover(f.token, proof); result.Code != http.StatusForbidden {
		t.Fatalf("unbound grant authorized device recovery: %d", result.Code)
	}
	proof.TransportKey = strings.Repeat("c", 43)
	if result := recover(token, proof); result.Code != http.StatusForbidden {
		t.Fatalf("swapping the key after signing authorized device recovery: %d", result.Code)
	}
}
