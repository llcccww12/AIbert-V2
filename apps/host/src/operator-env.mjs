/** Prefer the current operator setting and accept its previous spelling on existing deployments. */
export function readHostEnv(key, env = process.env) {
  return env[`AIBERT_HOST_${key}`] ?? env[`CINDY_HOST_${key}`];
}
