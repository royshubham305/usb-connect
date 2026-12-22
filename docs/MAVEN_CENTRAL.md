# Maven Central preparation

Status: configuration prepared locally in alpha 8. Nothing is published to
Maven Central, and no credentials are stored in this repo.

Before publishing:

1. Create or confirm the Central Portal account and namespace. The current
   JitPack group is `com.github.royshubham305.usb-connect`. Confirm whether
   that namespace can be verified on Central, or choose a Central namespace
   such as an `io.github` group and update docs and coordinates in one
   release. Do not publish under a namespace that is not verified.
2. Create a GPG signing key outside the repo. Store the private key and
   passphrase only in local secure storage or CI secrets.
3. Create Central Portal user token credentials outside the repo.
4. Set environment variables for the Gradle publishing block:
   `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`,
   `SIGNING_KEY_ID`, `SIGNING_PASSWORD`, `SIGNING_KEY_FILE`.
5. Publish a snapshot or staging deployment first, inspect POM, AAR, sources
   jar and signatures, then release from the portal.
6. Prove a clean outside app resolves the Central coordinate and a crash
   reaches the agent before claiming Central works.

The Gradle block only adds the Central repository and signing when those
environment variables exist, so local and JitPack builds stay unchanged.
