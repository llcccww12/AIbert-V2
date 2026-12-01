package proxy

import (
	"bytes"
	"encoding/json"
	"slices"
)

// DSH appends tool-result images after the user's references. Count backwards
// so the model sees the image it just read and the newest remaining references.
func limitChatImages(body []byte, limit int) []byte {
	if !bytes.Contains(body, []byte(`"image_url"`)) {
		return body
	}
	request, _, err := rawObject(body)
	if err != nil {
		return body
	}
	var messages []json.RawMessage
	if json.Unmarshal(request["messages"], &messages) != nil {
		return body
	}
	changed := false
	for i := len(messages) - 1; i >= 0; i-- {
		message, _, err := rawObject(messages[i])
		if err != nil {
			continue
		}
		content := message["content"]
		if !bytes.Contains(content, []byte(`"image_url"`)) {
			continue
		}
		var parts []json.RawMessage
		if json.Unmarshal(content, &parts) != nil {
			continue
		}
		trimmed := false
		for j := len(parts) - 1; j >= 0; j-- {
			var part struct{ Type string }
			if json.Unmarshal(parts[j], &part) != nil || part.Type != "image_url" {
				continue
			}
			if limit > 0 {
				limit--
				continue
			}
			parts[j] = nil
			trimmed = true
		}
		if trimmed {
			parts = slices.DeleteFunc(parts, func(part json.RawMessage) bool { return part == nil })
			parts = append(parts, json.RawMessage(`{"type":"text","text":"[Older images omitted to fit the model's image limit.]"}`))
			message["content"], _ = json.Marshal(parts)
			messages[i], _ = json.Marshal(message)
			changed = true
		}
	}
	if !changed {
		return body
	}
	request["messages"], _ = json.Marshal(messages)
	projected, err := json.Marshal(request)
	if err != nil {
		return body
	}
	return projected
}
