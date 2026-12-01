package relay

import (
	"context"
	"time"

	"aibertai.local/backend/internal/identity"
	"github.com/coder/websocket"
)

type presenceSocket struct {
	grantID string
	seen    time.Time
	stop    context.CancelFunc
}

// Presence reports activity without admitting the device to the execution routes.
func (s *Service) Presence(user, machine string) (time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := target{user, machine}
	if p := s.presence[key]; p != nil {
		return p.seen, true
	}
	if r := s.routes[key]; r != nil && r.ready && !r.closed && time.Since(r.seen) < 45*time.Second {
		return r.seen, true
	}
	return time.Time{}, false
}

func (s *Service) keepPresence(ctx context.Context, ws *websocket.Conn, key target, grant string, public []byte, credential identity.AccessCredential) {
	ctx, stop := context.WithDeadline(ctx, credential.ExpiresAt)
	defer stop()
	// Presence carries no application messages. CloseRead also reads the
	// control frames needed by Ping and cancels the context on disconnect.
	ctx = ws.CloseRead(ctx)
	touch := func(ctx context.Context, now time.Time) bool {
		write, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		ok, err := s.devices.TouchPresence(write, key.user, key.machine, public, now)
		return err == nil && ok
	}
	seen := time.Now()
	if !touch(ctx, seen) {
		return
	}
	socket := &presenceSocket{grantID: grant, seen: seen, stop: stop}
	s.mu.Lock()
	if s.presence == nil {
		s.presence = make(map[target]*presenceSocket)
	}
	old := s.presence[key]
	s.presence[key] = socket
	s.mu.Unlock()
	if old != nil {
		old.stop()
	}
	defer func() {
		s.mu.Lock()
		if s.presence[key] == socket {
			delete(s.presence, key)
		}
		s.mu.Unlock()
		// Persist successful pongs even for connections shorter than a minute.
		touch(context.WithoutCancel(ctx), seen)
	}()
	reply, cancel := context.WithTimeout(ctx, 5*time.Second)
	err := writeWS(reply, ws, map[string]string{"type": "presence_ready"})
	cancel()
	if err != nil {
		return
	}
	timer := time.NewTicker(30 * time.Second)
	defer timer.Stop()
	lastPersisted := seen
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			probe, cancel := context.WithTimeout(ctx, 10*time.Second)
			valid, err := s.identity.ValidCredential(probe, credential)
			if valid && err == nil {
				err = ws.Ping(probe)
			}
			cancel()
			if !valid || err != nil {
				return
			}
			seen = time.Now()
			s.mu.Lock()
			socket.seen = seen
			s.mu.Unlock()
			if seen.Sub(lastPersisted) >= time.Minute {
				if !touch(ctx, seen) {
					return
				}
				lastPersisted = seen
			}
		}
	}
}
