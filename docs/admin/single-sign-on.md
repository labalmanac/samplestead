# Single sign-on

People can sign in to samplestead with the account they already have at your organisation, through OpenID Connect (OIDC). Keycloak, Microsoft Entra ID, Google Workspace, Okta, Authentik, Auth0 and most university identity providers speak it.

It is optional and **off by default**. With it off, samplestead makes no request to any identity provider and the sign-in page shows only the username and password form.

## Setting it up

1. **Register samplestead with your identity provider** as a web application ("confidential client") that uses the authorization code flow. Give it this redirect address:

   ```
   https://lab.example.org/api/auth/oidc/callback
   ```

   with your own server address in front. Settings shows the exact address to register. Ask for the scopes `openid profile email`. Note the client id and the client secret.

2. **Tell samplestead**, in the app under Settings, People, Single sign-on, or with environment variables:

   | Setting | Environment variable | |
   |---|---|---|
   | Issuer | `SAMPLESTEAD_OIDC_ISSUER` | The address of the provider, for example `https://login.example.org/realms/lab`. samplestead reads `<issuer>/.well-known/openid-configuration` from it. |
   | Client id | `SAMPLESTEAD_OIDC_CLIENT_ID` | |
   | Client secret | `SAMPLESTEAD_OIDC_CLIENT_SECRET` | Leave empty for a public client. PKCE is used either way. |
   | Words on the button | `SAMPLESTEAD_OIDC_LABEL` | "Sign in with …" |
   | Address of this server | `SAMPLESTEAD_PUBLIC_URL` | As people type it. Needed when a proxy sits in front, because the server then cannot see its own address. |
   | Allowed email domains | `SAMPLESTEAD_OIDC_ALLOWED_DOMAINS` | Separated by commas. See below. |
   | Create accounts on first sign-in | `SAMPLESTEAD_OIDC_AUTO_CREATE=1` | Off by default. See below. |
   | Scopes | `SAMPLESTEAD_OIDC_SCOPES` | Default `openid profile email`. |

   Settings saved in the app win over the environment. While single sign-on comes from the environment, the app shows it and does not change it.

3. Press **Test the connection**, save, and try the button on the sign-in page in a private window before you tell anyone.

The issuer must be an `https://` address. Plain `http://` is accepted for `localhost` only, for trying things out.

## Who gets in

Single sign-on answers "who is this". Whether that person has an account in the lab is decided like this:

1. **Someone who signed in this way before** is recognised by the identity itself (the provider's issuer and subject), not by a name. Renaming them at the provider changes nothing.
2. **Someone new to single sign-on with an existing account**: the account is found by username. The identity's `preferred_username` must equal the username in samplestead. If you list allowed email domains, the part of a verified email address before the `@` is tried too. At that first sign-in the identity is tied to the account, and the tie is written to the audit trail.
3. **Someone without an account** is turned away with a message, unless "create a member account the first time someone new signs in" is switched on. Then they get a member account, named after their username or email address, without a password.

So the careful way to run it is the default: an admin adds each person under Settings, People, with the username they have at the provider, and only those people get in.

Two rules protect accounts:

- An account is tied to **one** identity of the provider. A second person who has the same name at the provider does not get into an account that is already tied. They are refused, or get their own account if accounts are created on first sign-in.
- With **allowed email domains** set, an identity without a verified email address in one of those domains gets no account at all, existing or new. Set it when your provider also holds people from outside the lab, for example a whole university.

Deactivating an account in samplestead keeps its person out, single sign-on or not. Removing someone at the provider does not end a session they already have here: sessions last up to 30 days, or the idle time set under Settings. Deactivate the account to end them at once.

## Passwords still matter for signing

Locking an entry, reviewing, approving a protocol version and signing a file ask for the signer's password again. That is the second half of an electronic signature, and single sign-on does not replace it.

- A person who had a password before keeps it and can use both ways to sign in.
- A person whose account was made by single sign-on has no password. No password opens that account. To sign records they set one under Settings, Your account. This first password can be set in the ten minutes after a single sign-on, so a session left open on a shared computer cannot be used to set it later. From then on, changing it needs the current one, as for everyone.
- An admin can always set a password for someone under Settings, People.

The first account of a lab is always made with a password, at set-up. Keep that admin password: it is how you get in if the identity provider is down or misconfigured. Password sign-in cannot be switched off.

## What is checked at every sign-in

- The **state** value that comes back must be the one this browser was sent away with (it is kept in a cookie for ten minutes), and it works once.
- The **ID token** must be signed by a key the provider publishes, with RS256/384/512, PS256/384/512, ES256/384/512 or EdDSA. Unsigned tokens and tokens signed with a shared secret are refused.
- Its **issuer** must be the configured one, its **audience** this client, it must **not be expired**, and it must carry the **nonce** of this sign-in.
- The provider's configuration must name the same issuer as the one you entered.

Every sign-in is written to the audit trail with the method `sso`, and every refusal with its reason. The client secret is stored in the lab database like the model key, never appears in the audit trail, and is never sent back to the browser.

## Not included

- Roles from the provider: everyone made by single sign-on is a member, and an admin promotes people in samplestead.
- Single logout: signing out of samplestead does not sign you out of the provider, and the other way round.
- SAML and LDAP. If your organisation only has those, put a bridge such as Keycloak in between.
- Switching password sign-in off.

## What has been tried

The flow is covered by automated tests against a stand-in provider (`test/oidc.test.ts`, and URS-AC-10 and URS-AC-11 in `test/compliance.test.ts`): the full round trip, each way an ID token can be wrong, a replayed or foreign state, a provider that is down, account matching, domains, and accounts without a password. **It has not yet been run against a real identity provider.** Try it against yours on a test lab first, and please report what you find.
