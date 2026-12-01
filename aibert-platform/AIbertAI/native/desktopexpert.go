package main

import (
	"context"
	"encoding/json"
	"errors"
)

type expertSelection struct {
	ID   string
	Name string
}

func (h *relaySessionHost) setDesktopSessionExpert(ctx context.Context, raw json.RawMessage) (any, error) {
	var p struct {
		SessionID, ExpertID string
		Meta                struct{ ExpectedRevision *int } `json:"_meta"`
	}
	if json.Unmarshal(raw, &p) != nil || !validUUID(p.SessionID) {
		return nil, errors.New("invalid_session_parameters")
	}
	if p.ExpertID != "" && p.ExpertID != designExpertID {
		return nil, errors.New("invalid_session_parameters")
	}
	var expert expertSelection
	if p.ExpertID == designExpertID {
		if h.local == nil || h.designBridge == nil {
			return nil, errors.New("expert_unavailable")
		}
		root, _, err := h.workspaceRoot(p.SessionID)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		if workspaceDesign(root, p.SessionID) == nil {
			return nil, errors.New("invalid_design_workspace")
		}
		expert = expertSelection{ID: designExpertID, Name: "创作模式"}
	}
	l := h.live
	l.mu.Lock()
	defer l.mu.Unlock()
	row, ok := l.sessions[p.SessionID]
	if !ok {
		return nil, errors.New("session_not_found")
	}
	if row.State == "running" || l.compacting[p.SessionID] || p.Meta.ExpectedRevision != nil && *p.Meta.ExpectedRevision != row.ResourceRevision {
		return nil, errors.New("configuration_conflict")
	}
	if row.ExpertID != expert.ID {
		row.ExpertID, row.ExpertName = expert.ID, expert.Name
		if row.Engine == "dsh" {
			available := true
			row.AgentTeamAvailable = &available
		}
		row.ResourceRevision++
		if err := l.save(row); err != nil {
			return nil, err
		}
	}
	return map[string]any{"expertId": row.ExpertID, "_meta": map[string]int{"configurationRevision": row.ResourceRevision}}, nil
}
