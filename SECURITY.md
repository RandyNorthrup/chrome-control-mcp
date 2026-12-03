# Security Policy

## Supported Versions

Security fixes are provided for the latest minor release on `main`:

| Version | Supported |
| ------- | --------- |
| 1.16.x  | Yes       |
| < 1.16  | No        |

## Reporting a Vulnerability

Do not publish credential material or working exploit details in a public GitHub issue.

Report suspected security vulnerabilities privately through GitHub Security Advisories:

- [Report a vulnerability privately](https://github.com/RandyNorthrup/chrome-control-mcp/security/advisories/new)

Please include:

- A clear description of the issue and affected component (C++ MCP server, native messaging relay, Chrome extension, VS Code extension, or installer/updater).
- Minimal reproduction steps or proof-of-concept details.
- Any relevant OS, Chrome, and `chrome-control-mcp` version information.

You can expect an acknowledgement within 5 business days and coordinated disclosure once a fix is ready.

## Security Architecture

For the full threat model, security profiles (`read_only` vs. full access), extension permissions, upload confinement, and process-identity boundaries, see [docs/SECURITY.md](docs/SECURITY.md).
