# Pi role policies

The optional `create --worker pi --pi-policy <absolute-file>` mode supplies a
controller-owned policy outside the replica. It disables built-in tools, MCP,
automatic extensions, skills, context files and prompt templates. Only the Bridge
extension and scoped file extension are explicitly loaded. Other Pi sessions keep
their existing behavior. Models remain selected through the existing model option.

Example policy (paths are supplied by the controller):

```json
{
  "version": 1,
  "role": "auditor",
  "root": "<absolute replica directory>",
  "read": ["src/**", "README.md"],
  "write": []
}
```

The implementer role may have explicit write patterns. Patterns use POSIX separators,
single-star segment matching, and double-star path matching. Empty read scopes are
rejected. Directory listings return only scoped ordinary files. Hidden directories
are omitted from recursive listings. Git and Pi metadata are always inaccessible.
File tools reject traversal, alternate data streams, links, junctions and files with
multiple hard links. Reads and writes are limited to 1 MiB per file operation.

Create without a prompt. Before sending any requirement, the controller must read
the policy file's adjacent `.ready` JSON and verify version, session UUID, role and
canonical root against the current request. A policy needs its own unique path per
session. Missing or stale acknowledgement prevents dispatch; this feature does not
yet provide the controller-side handshake, lifecycle or final acceptance.

This is a tool permission boundary for trusted Pi and trusted Bridge extensions.
It is not an OS sandbox for malicious extensions, arbitrary programs or concurrent
filesystem attackers. Both trusted extensions execute with the local user's process
permissions. Independent execution of untrusted tests needs a separate boundary.
No user-global Pi configuration is modified.

Offline behavior tests: `node --test test/pi-policy.test.mjs`. Live Pi role probes
are separate acceptance work and must never be assumed to pass from these tests.
