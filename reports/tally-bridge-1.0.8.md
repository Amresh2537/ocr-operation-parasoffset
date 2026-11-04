# Bridge 1.0.8 - direct Tally HTTP and collection XML

Customer evidence: the Tally process owned local port 9000, while company reads and a diagnostic Node GET timed out. A curl HTTP/1.0 GET also connected but received no response bytes. These observations do not establish that Node fetch or the XML format caused the customer's Tally behavior. No live success is claimed.

The bridge now sends Tally XML through a native Node HTTP/HTTPS client with a fresh direct connection, explicit UTF-8 Content-Length, and Connection: close. Hosted application uploads/authentication keep their existing transport. Collection fields are emitted as separate NATIVEMETHOD tags, following [Tally's official XML example](https://help.tallysolutions.com/article/DeveloperReference/integration-capabilities/case_study_1.htm/). The company test again uses the saved timeout instead of the 30-second cap introduced in 1.0.7. No browser GET health check is used to gate the actual company XML query.

Timeout messages include the failed stage, whether TCP connected, HTTP status availability, and received byte count. The 20-voucher detail-request maximum, lightweight ID index, smaller read retries, byte-bounded uploads, response validation, checkpoint protections and live status remain. Existing token/configuration storage is unchanged. No separate customer diagnostic is required by this package.

Native HTTP tests cover real loopback sockets, fresh connections, UTF-8 lengths and large bodies, an actual company XML POST using NATIVEMETHOD, abort before response headers, abort during an incomplete body, and empty responses. Parser tests use a substituted transport. The standalone package integration test launches the generated bridge with isolated settings and simulated Tally/application endpoints, checking failure recovery, concurrency, status, watermark and token preservation. These are local tests, not the customer's real Tally installation.

Delivery: release/paras-tally-bridge-1.0.8.zip and release/paras-tally-bridge. Extract the program files into the existing C:\paras-tally-bridge installation after stopping its bridge process; retain bridge-data. Start start-bridge.cmd and confirm Bridge 1.0.8 before the normal Test Tally/full report-only reconciliation flow.

No customer process, token, configuration, hosted deployment or ERP record was changed from this workspace. Customer live Tally acceptance remains unverified.
