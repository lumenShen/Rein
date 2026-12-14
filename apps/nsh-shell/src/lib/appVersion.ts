// 客户端运行时版本与官方发布源常量。
//
// `APP_VERSION` 由 `scripts/release-version.mjs --bump <ver>` 与 `Cargo.toml`、`nsh.json`、
// `package.json` 同步维护，并在 CI / Release 中校验一致性，避免界面与包体版本号漂移。

export const APP_VERSION = "0.16.0";

export const GITHUB_REPO = "lumenShen/Rein";

export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`;
