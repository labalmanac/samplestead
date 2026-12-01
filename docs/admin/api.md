# The HTTP API

The web app talks to the server through one HTTP API and uses nothing else, so everything the app does can be scripted.

| | |
|---|---|
| `GET /api/docs` | A reference page for people: every operation, its parameters and who may call it. It runs no script and loads nothing from elsewhere. |
| `GET /api/openapi.json` | The same as an OpenAPI 3.1 document, for Swagger UI, Redoc, Postman, Insomnia and client generators. |
| `GET /api/health` | `{"ok":true,"version":"…"}` when the server is up and can read its database. For health checks. |

All three are served without a sign-in. They describe the API, not the lab.

## Calling it

```bash
# sign in and keep the session cookie
curl -c jar -H 'x-samplestead: 1' -H 'content-type: application/json' \
     -d '{"username":"ada","password":"…"}' http://localhost:4173/api/login

# read
curl -b jar 'http://localhost:4173/api/samples?q=HeLa&limit=5'

# change something, with a reason that is kept in the audit trail
curl -b jar -X PATCH -H 'x-samplestead: 1' -H 'content-type: application/json' \
     -H 'x-change-reason: Recounted%20after%20thaw' \
     -d '{"quantity":4}' http://localhost:4173/api/samples/12
```

- **Sign in** with `POST /api/login`. It answers with a session cookie, `samplestead_session`. Send it with every other call.
- **Every call that is not a GET** must carry the header `x-samplestead: 1`. A browser on another website cannot add that header to a request, which is what keeps other sites from acting for a signed-in person.
- **A reason** for a change can travel in `x-change-reason`, percent-encoded. Deleting a result set requires one.
- **Errors** are a 4xx or 5xx status with `{"error":"…"}` in plain words.
- Whatever a script changes is written to the audit trail under the account it signed in with. Give a script its own account, so the trail shows what was done by hand and what was not.
- Signing (locking an entry, reviewing, approving) asks for the password in the call itself. There are no API keys: a script signs in like a person.

## How complete the description is

Every route the server has is in the document. Paths, methods, path and query parameters, the fields of request bodies and who may call an operation are described. **Responses are not described field by field yet**: the document says "JSON" and no more. A generated client therefore gets typed requests and untyped responses.

A test (`test/openapi.test.ts`) keeps the description honest: it fails when an operation is described that the server no longer has, it calls every described operation without a sign-in and as a member to check the stated access, and it checks that the document is well-formed. A route added to the server without a description still appears in the document, under "Other", marked as not described yet.

The description lives in `src/server/openapi.ts`, one line per operation.

## For assistants and agents

To let an MCP client work with a lab, use the MCP server instead (`samplestead mcp`, see the README). It has the same safety rules as the built-in assistant, which a raw API session does not.
