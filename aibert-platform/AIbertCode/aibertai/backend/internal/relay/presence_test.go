package relay

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/coder/websocket"
)

// Integration: the production bridge must report a proved presence as online
// without adding an execution route. Ordinary bridge tests do not exercise
// identity-only connections persisting beyond their handshake.
func TestPresenceIsSeparateFromExecutionAndStopsOnGrantRevocation(t *testing.T) {
	f := newFixture(t)
	token, grant := f.mint(t, f.user, []string{"device:bind", "session:report"})
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hello := Hello{
		Type: "hello", TunnelVersion: 1, ChannelKind: "control", Intent: "bind_identity",
		MachineID: uuid.New().String(), ExecutionPublicKey: base64.RawURLEncoding.EncodeToString(public),
		BootID: uuid.New().String(), DisplayName: "Presence test", Platform: "macos", Arch: "arm64",
		DeploymentMode: "desktop_managed", Protocols: map[string][]int{"acp": {1}, "runtime_api": {1}},
	}
	const query = "channel_kind=control&tunnel_version=1&presence=1"
	ws, ready := f.handshakeAt(t, hello, private, query, token)
	if !ready.Bound || len(ready.PublicAddresses) != 0 || ready.LeaseEpoch != 0 {
		t.Fatalf("presence must not publish an execution address: %+v", ready)
	}
	var ack struct {
		Type string `json:"type"`
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err := readWS(ctx, ws, &ack); err != nil || ack.Type != "presence_ready" {
		t.Fatalf("presence did not acknowledge readiness: %v %+v", err, ack)
	}
	seen, online := f.s.Presence(f.user, hello.MachineID)
	if !online || seen.IsZero() || f.s.current(target{f.user, hello.MachineID}) != nil {
		t.Fatal("proved device must be online without an execution route")
	}
	if err := f.ids.RevokeGrant(ctx, grant, "test_logout"); err != nil {
		t.Fatal(err)
	}
	if _, online := f.s.Presence(f.user, hello.MachineID); online {
		t.Fatal("revoked grant still appears online")
	}
	if _, _, err := ws.Read(ctx); err == nil {
		t.Fatal("revoked grant left its presence socket open")
	}

	unscoped, _ := f.mint(t, f.user, []string{"device:bind"})
	url := strings.Replace(f.server.URL, "http", "ws", 1) + "/api/v1/endpoint-bridge?" + query
	blocked, response, err := websocket.Dial(ctx, url, &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + unscoped}},
	})
	if blocked != nil {
		_ = blocked.CloseNow()
	}
	if err == nil || response == nil || response.StatusCode != 403 {
		t.Fatal("device:bind without session:report must not open presence")
	}
}
