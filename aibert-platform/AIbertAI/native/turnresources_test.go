package main

import (
	"crypto/sha256"
	"fmt"
	"testing"
)

func TestTurnResourcesAndSkillEvents(t *testing.T) {
	const skill, model = "a2bd985c-9f71-4b85-937a-c41b1b104d38", "a4bd985c-9f71-4b85-937a-c41b1b104d38"
	turn := acpTurn{Model: model}
	turn.recordDSHResources(t.Context(), acpSession{})
	turn.useResource("connector", "not-a-uuid")
	if len(turn.Resources) != 1 {
		t.Fatalf("resources = %+v", turn.Resources)
	}
	id, items := resourceSnapshot(turn.Resources)
	if len(items) != 1 || items[0]["resource_id"] != model || id == fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("[]"))) {
		t.Fatalf("snapshot %s %+v", id, items)
	}
	if empty, _ := resourceSnapshot(nil); empty != fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("[]"))) {
		t.Fatalf("empty snapshot changed: %s", empty)
	}

	call := func(args string, failed int) workspaceToolRun {
		c := &modelToolUse{}
		c.Function.Name, c.Function.Arguments = "skill", args
		return workspaceToolRun{DSHCallID: "call", Call: c, Report: reportedTool{Failed: failed}}
	}
	turn.ToolRuns = []workspaceToolRun{call(`{"name":"aibert-`+skill+`"}`, 0), call(`{"name":"office-docx"}`, 1), call(`{}`, 0)}
	events := turn.skillEvents()
	if len(events) != 2 || events[0]["skill_id"] != skill || events[0]["origin"] != "server" ||
		events[1]["skill_id"] != "office-docx" || events[1]["origin"] != "builtin" || events[1]["ok"] != false || events[1]["ordinal"] != 1 {
		t.Fatalf("skill events = %+v", events)
	}
}
