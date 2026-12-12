# Security policy

Veytraxa is in local beta preparation. Report suspected security issues privately to the maintainer through a channel agreed with the maintainer. On a future public repository use its private vulnerability reporting feature when enabled. Include the package version, environment, vulnerable API or asset, and an appropriately sanitized reproduction.

Treat scene manifests as trusted build outputs. Host them and their resources on HTTPS or secure loopback with the documented response headers. A content hash proves integrity relative to that manifest. Keep authoring inputs and access tokens out of published artifacts. The SDK sends no telemetry by default.
