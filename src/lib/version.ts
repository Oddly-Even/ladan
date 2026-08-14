/**
 * The running build's version — the value a bundle's `requires.ladan` range is
 * checked against.
 *
 * `package.json` stays at `0.0.0`: releases are GHCR semver tags, not npm
 * publishes, so the real version only exists at image-build time. The Docker
 * build passes it as `LADAN_VERSION`. A build without it is a development
 * build, and `isDevBuild` makes every compatibility range pass rather than
 * refusing every bundle on a checkout.
 */
export const LADAN_VERSION = process.env.LADAN_VERSION?.trim() || "0.0.0";

/** True on an untagged development build, where version gates are meaningless. */
export const isDevBuild = LADAN_VERSION === "0.0.0";
