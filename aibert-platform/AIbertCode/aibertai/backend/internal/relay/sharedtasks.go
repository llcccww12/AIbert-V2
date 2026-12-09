package relay

import (
	"context"
	"crypto/ed25519"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
	"time"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var sharingNonce = regexp.MustCompile("^[0-9a-f]{64}$")

// The private Agent-Net process keeps transport certificates and encrypted
// traffic. AIbert alone verifies its OAuth devices and determines membership.
func (s *Service) RegisterSharedTasks(router chi.Router, upstream, serviceKey string, authorize func(context.Context, string, string, string, string) (bool, error)) error {
	if upstream == "" && serviceKey == "" {
		return nil
	}
	target, err := url.Parse(upstream)
	if err != nil || target.Scheme != "http" || target.Path != "" || target.User != nil ||
		target.RawQuery != "" || target.Fragment != "" || target.Port() == "" ||
		!net.ParseIP(target.Hostname()).IsLoopback() || len(serviceKey) < 32 {
		return errors.New("共享中转必须配置本机服务地址和独立凭证")
	}
	proxy := &httputil.ReverseProxy{Rewrite: func(request *httputil.ProxyRequest) {
		request.SetURL(target)
		request.SetXForwarded()
		request.Out.Header.Del("Cookie")
		request.Out.Header.Del("X-AIbert-Relay-Key")
	}}
	router.HandleFunc("/api/agent-net/*", func(w http.ResponseWriter, r *http.Request) {
		// Keep the generic relay's bundled invitation pages and branding private.
		if strings.HasPrefix(r.URL.Path, "/api/agent-net/provider-share/") ||
			strings.HasPrefix(r.URL.Path, "/api/agent-net/shared-task/") {
			resource.Fail(r.Context(), w, resource.NotFound)
			return
		}
		proxy.ServeHTTP(w, r)
	})
	registerSharingJoinPage(router, "shared-task", "加入 AIbert 共享任务", "也可以复制此链接，在 AIbert 的「共享任务」中粘贴。")
	registerSharingJoinPage(router, "provider-share", "打开 AIbert 模型分享", "登录同一企业服务器后，可以向分享者申请使用模型。")
	router.Get("/.well-known/aibert-sharing-jwks.json", func(w http.ResponseWriter, r *http.Request) {
		keys := make([]map[string]string, 0, len(s.verificationKeys))
		for _, key := range s.verificationKeys {
			keys = append(keys, map[string]string{"kty": "OKP", "crv": "Ed25519", "alg": "EdDSA", "kid": key["kid"], "x": key["public_key"]})
		}
		resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"keys": keys})
	})
	router.With(s.identity.RequireAgent).Post("/api/v1/shared-task-identity", s.sharedTaskIdentity)
	router.With(s.identity.RequireAgent).Post("/api/v1/provider-share-identity", s.providerShareIdentity)
	router.Post("/api/internal/v1/shared-task-membership", func(w http.ResponseWriter, r *http.Request) {
		address, _, _ := net.SplitHostPort(r.RemoteAddr)
		if !net.ParseIP(address).IsLoopback() || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-AIbert-Relay-Key")), []byte(serviceKey)) != 1 {
			resource.Fail(r.Context(), w, resource.NotFound)
			return
		}
		var input struct {
			Session string
			Owner   string
			Host    string
			Guest   string
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&input) != nil {
			failure(r.Context(), w, http.StatusBadRequest, "invalid_request")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		allowed, err := authorize(ctx, input.Session, input.Owner, input.Host, input.Guest)
		if err != nil {
			failure(ctx, w, http.StatusServiceUnavailable, "authorization_state_unavailable")
			return
		}
		resource.JSON(ctx, w, http.StatusOK, resource.Object{"allowed": allowed})
	})
	return nil
}

func registerSharingJoinPage(router chi.Router, kind, title, instructions string) {
	prefix := "/api/agent-net/" + kind
	router.Get(prefix+"/join", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; frame-ancestors 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		_, _ = fmt.Fprintf(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>%s</title><main><h1>%s</h1><p><a id="open" hidden>打开 AIbert</a></p><p>%s</p><a href="/#downloads">下载 AIbert</a></main><script src="./aibert-join.js" defer></script></html>`, title, title, instructions)
	})
	router.Get(prefix+"/aibert-join.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = fmt.Fprintf(w, `const receipt = location.hash.slice(1).split("?")[0];
if (receipt.length <= 4096 && /^[A-Za-z0-9._:-]+$/.test(receipt)) {
  const open = document.getElementById("open");
  open.href = "aibert://%s/join?" + new URLSearchParams({invitation: receipt, server: location.origin});
  open.hidden = false;
}`, kind)
	})
}

func (s *Service) sharedTaskIdentity(w http.ResponseWriter, r *http.Request) {
	s.sharingIdentity(w, r, false)
}

func (s *Service) providerShareIdentity(w http.ResponseWriter, r *http.Request) {
	s.sharingIdentity(w, r, true)
}

func (s *Service) sharingIdentity(w http.ResponseWriter, r *http.Request, providerShare bool) {
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	p, _ := identity.PrincipalFromContext(ctx)
	if p.Purpose != "user" || p.ClientID != "monkeyai-desktop" || !p.Has("device:bind") ||
		!p.Has("session:report") || p.MachineID == "" || p.KeyID == "" {
		failure(ctx, w, http.StatusForbidden, "device_identity_required")
		return
	}
	var input struct{ Nonce, Purpose string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 512)).Decode(&input) != nil ||
		input.Nonce != "" && !sharingNonce.MatchString(input.Nonce) ||
		providerShare && (input.Nonce == "" || input.Purpose != "share-link" && input.Purpose != "share-request") ||
		!providerShare && input.Purpose != "" {
		failure(ctx, w, http.StatusBadRequest, "invalid_request")
		return
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		failure(ctx, w, http.StatusServiceUnavailable, "authorization_state_unavailable")
		return
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	allowed, err := s.devices.AuthenticateSharedTaskHost(ctx, tx, p, p.MachineID)
	if err != nil || !allowed {
		failure(ctx, w, http.StatusForbidden, "device_identity_required")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	result := resource.Object{"accountId": p.UserID, "deviceId": p.MachineID}
	if input.Nonce != "" {
		now := time.Now()
		expires := now.Add(time.Minute)
		header, _ := json.Marshal(resource.Object{"alg": "EdDSA", "kid": s.kid})
		claims := resource.Object{"iss": s.config.PublicURL, "sub": p.UserID, "device": p.MachineID,
			"aud": "aibert-agent-net-sharing", "typ": "identity-card", "purpose": "network-session", "region": "global",
			"nonce": input.Nonce, "iat": now.Unix(), "exp": expires.Unix()}
		if providerShare {
			user, _ := identity.UserFromContext(ctx)
			name := strings.TrimSpace(user.Name)
			if name == "" || strings.Contains(name, "@") {
				name = "AIbert 用户"
			}
			claims["aud"] = "aibert-provider-share"
			claims["purpose"] = input.Purpose
			claims["name"] = name
			claims["picture"] = user.AvatarURL
		}
		payload, _ := json.Marshal(claims)
		encode := base64.RawURLEncoding.EncodeToString
		message := encode(header) + "." + encode(payload)
		result["card"] = message + "." + encode(ed25519.Sign(s.key, []byte(message)))
		result["expiresAt"] = expires.UTC().Format(time.RFC3339)
	}
	resource.JSON(ctx, w, http.StatusOK, result)
}
