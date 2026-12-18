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

Create without a prompt. The Runtime freezes the policy version, role and canonical
root at creation and rejects a policy path with an existing `.ready` file. Each
session needs its own unique policy path. The extension writes the adjacent `.ready`
JSON only after selecting its scoped tools. Both `send` and raw terminal input check
the version, session UUID, role and root before queueing bytes. Missing, malformed
or stale acknowledgement prevents dispatch. The caller should wait for readiness
before sending a requirement. This capability does not implement task lifecycle
or final acceptance.

This is a tool permission boundary for trusted Pi and trusted Bridge extensions.
It is not an OS sandbox for malicious extensions, arbitrary programs or concurrent
filesystem attackers. Both trusted extensions execute with the local user's process
permissions. Independent execution of untrusted tests needs a separate boundary.
No user-global Pi configuration is modified.

Offline behavior tests: `node --test test/pi-policy.test.mjs`. Live Pi role probes
are separate acceptance work and must never be assumed to pass from these tests.
For an explicit live check, supply a JSON file with `auditor` and `implementer` model
selectors from local configuration, and use a new evidence directory:

```sh
node scripts/pi-policy-probe.mjs --run-live --binary <absolute-candidate-binary> --config <role-models.json> --output <new-evidence-directory>
```

The probe starts its own Runtime namespace, uses session storage inside the evidence
directory, and closes only sessions it created. It checks actual Pi tool-call
records, file contents and external marker files. The automatic-extension, path
traversal, absolute path, junction, protected-file, stale-handshake and Shell checks
must succeed along with an authorized read and implementer write. Retain failed
probe directories as evidence. Runtime/CLI versions must match; a launcher can
otherwise fail to decode protocol events added by a newer Runtime.

Windows acceptance on 2026-12-18 used Pi 1.10.0 with the locally configured role
models. The original `--no-tools` launch produced no scoped tools; replacing it
with `--no-builtin-tools` restored authorized operations. A separate pre-fix probe
confirmed that `!node` could create an external marker. The restricted extension's
`user_bash` handler now returns a handled failure for both `!` and `!!`. After the
fix, the live probe completed actual authorized reads/writes and rejected the
boundary attempts, with protected bytes and Shell markers unchanged. These are
Windows live results; other operating systems rely on CI and require their own
explicit live probe before claiming equivalent deployment acceptance.
