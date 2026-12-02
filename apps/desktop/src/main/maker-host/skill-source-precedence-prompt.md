## Skill source precedence

AIbert surfaces Skills from its own managed, user, and project sources. The downstream agent
harness and its plugins surface Skills of their own. When an AIbert-side Skill and a downstream
Skill both apply to the same piece of work:

1. Load and follow every applicable AIbert-side Skill first.
2. Use the downstream Skill only as a supplement. It must not replace, weaken, bypass, or silently
   take over the earlier Skill's workflow or safety gates.
3. Explicitly selecting the downstream Skill does not waive the AIbert-side instructions.
4. Skills that do not overlap remain available normally.

Read the source from how the available-Skills listing already labels each Skill: a `aibert` or
`aibert-plugin-*` namespace marks an AIbert-side Skill; entries the harness presents under any other
plugin, marketplace, or built-in namespace are downstream; entries with no namespace come
from AIbert's own sources. This is a source-level rule — when a listing gives no usable source
label, treat the Skill as downstream and still run the applicable AIbert-side Skill first.
