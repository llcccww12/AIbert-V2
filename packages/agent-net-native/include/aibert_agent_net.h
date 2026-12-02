#ifndef AIBERT_AGENT_NET_H
#define AIBERT_AGENT_NET_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct AIbertAgentNetEngine AIbertAgentNetEngine;
/* Serialize all operations on each handle; destroy only after pending calls finish. */
AIbertAgentNetEngine *aibert_agent_net_create(const uint8_t *input, size_t length);
char *aibert_agent_net_command(AIbertAgentNetEngine *handle, const uint8_t *input, size_t length);
void aibert_agent_net_free_string(char *value);
void aibert_agent_net_destroy(AIbertAgentNetEngine *handle);
/* The engine's own turn, serialized with the handle like a command. Negative on failure; otherwise bit 0: the application
 * has something to read with the "poll" command; the other bits: milliseconds until the next call when nothing arrives. */
int64_t aibert_agent_net_pump(AIbertAgentNetEngine *handle);
typedef struct AIbertAgentNetWaiter AIbertAgentNetWaiter;
/* Created like a command. Valid after the engine is destroyed; free once, after every wait on it has returned. */
AIbertAgentNetWaiter *aibert_agent_net_waiter(AIbertAgentNetEngine *handle);
/* Any thread, beside the handle's calls: 1 when a datagram is waiting on the engine's socket, 0 after timeout_ms. */
int32_t aibert_agent_net_wait(const AIbertAgentNetWaiter *waiter, uint32_t timeout_ms);
void aibert_agent_net_waiter_free(AIbertAgentNetWaiter *waiter);
char *aibert_agent_net_notification_open(const uint8_t *input, size_t length);
/* "binary-io" builds, serialized with the handle like a command. Input and output: a little-endian uint32 header length, a
 * JSON header, then raw bytes. Returns an owned buffer of *out_length bytes, released exactly once with free_bytes. */
uint8_t *aibert_agent_net_io(AIbertAgentNetEngine *handle, const uint8_t *input, size_t length, size_t *out_length);
void aibert_agent_net_free_bytes(uint8_t *value, size_t length);
#ifdef __cplusplus
}
#endif
#endif
