//! 插件包完整性校验测试：清单形状、路径规则、体积上限与字节一致性。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_plugin_host::package::{
    DEFAULT_LIMITS, PackageFile, PackageLimits, PackageManifest, PackageViolation, sha256_hex,
    validate_manifest, verify_files,
};

/// 空内容的 SHA-256，用来断言编码格式（小写十六进制 64 位）。
const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

fn file(path: &str, bytes: &[u8]) -> PackageFile {
    PackageFile {
        path: path.to_owned(),
        sha256: sha256_hex(bytes),
        size: bytes.len() as u64,
    }
}

fn manifest(entry: &str, files: Vec<PackageFile>) -> PackageManifest {
    let total_bytes = files.iter().map(|file| file.size).sum();
    PackageManifest {
        plugin_id: "rein.demo".to_owned(),
        version: "2.0.0".to_owned(),
        entry: entry.to_owned(),
        files,
        total_bytes,
    }
}

/// 只含一个入口文件的合法包。
fn simple_manifest() -> PackageManifest {
    manifest("ui/App.js", vec![file("ui/App.js", b"export default 1;")])
}

fn contains_where(
    violations: &[PackageViolation],
    predicate: impl Fn(&PackageViolation) -> bool,
) -> bool {
    violations.iter().any(predicate)
}

fn invalid_reasons(violations: &[PackageViolation], path: &str) -> Vec<&'static str> {
    violations
        .iter()
        .filter_map(|violation| match violation {
            PackageViolation::InvalidPath {
                path: failed,
                reason,
            } if failed == path => Some(*reason),
            _ => None,
        })
        .collect()
}

#[test]
fn sha256_hex_matches_known_vectors() {
    assert_eq!(sha256_hex(b""), EMPTY_SHA256);
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(sha256_hex(b"abc").len(), 64);
}

#[test]
fn valid_package_passes_manifest_and_bytes() {
    let pkg = manifest(
        "ui/App.js",
        vec![
            file("ui/App.js", b"export default 1;"),
            file("ui/assets/vendor-9f2.css", b"body{margin:0}"),
            file("LICENSE", b"UNLICENSED"),
        ],
    );
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(violations.is_empty(), "合法包不应有违规: {violations:?}");

    let bytes = b"export default 1;";
    let css = b"body{margin:0}";
    let license = b"UNLICENSED";
    let files: [(&str, &[u8]); 3] = [
        ("ui/App.js", bytes),
        ("ui/assets/vendor-9f2.css", css),
        ("LICENSE", license),
    ];
    let violations = verify_files(&pkg, &files);
    assert!(
        violations.is_empty(),
        "字节一致时不应有违规: {violations:?}"
    );
}

#[test]
fn path_traversal_rejected_in_all_positions() {
    for path in ["../evil.js", "ui/../../evil.js", "ui/.."] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            contains_where(&violations, |violation| matches!(
                violation,
                PackageViolation::PathTraversal { path: failed } if failed == path
            )),
            "路径 {path} 应被判为穿越: {violations:?}"
        );
    }
}

#[test]
fn absolute_paths_rejected() {
    for path in [
        "/etc/passwd",
        "\\windows\\evil.js",
        "C:/Windows/evil.js",
        "c:evil.js",
        "//server/share/evil.js",
        "\\\\server\\share\\evil.js",
    ] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            contains_where(&violations, |violation| matches!(
                violation,
                PackageViolation::AbsolutePath { path: failed } if failed == path
            )),
            "路径 {path} 应被判为绝对路径: {violations:?}"
        );
    }
}

#[test]
fn backslash_separator_rejected() {
    let pkg = manifest("ui\\App.js", vec![file("ui\\App.js", b"x")]);
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    let reasons = invalid_reasons(&violations, "ui\\App.js");
    assert!(
        reasons.iter().any(|reason| reason.contains("反斜杠")),
        "反斜杠路径应被拒绝: {violations:?}"
    );
}

#[test]
fn empty_segment_and_trailing_slash_rejected() {
    for path in ["ui//App.js", "ui/App.js/", "./ui/App.js", "ui/./App.js"] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            !invalid_reasons(&violations, path).is_empty(),
            "路径 {path} 应被判为非法: {violations:?}"
        );
    }
    // 空路径（例如清单里手写成 ""）单独覆盖。
    let pkg = manifest("", vec![file("", b"x")]);
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(
        invalid_reasons(&violations, "").contains(&"路径为空"),
        "空路径应被拒绝: {violations:?}"
    );
}

#[test]
fn windows_illegal_characters_rejected() {
    for path in [
        "ui/a:b.js",
        "ui/a|b.js",
        "ui/a*b.js",
        "ui/a?b.js",
        "ui/a\"b.js",
        "ui/a<b.js",
        "ui/a>b.js",
        "ui/a\u{7}.js",
    ] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            !invalid_reasons(&violations, path).is_empty(),
            "路径 {path} 应被判为非法: {violations:?}"
        );
    }
}

#[test]
fn windows_reserved_device_names_rejected() {
    for path in [
        "con.txt",
        "CON",
        "ui/NUL.js",
        "ui/com1/data.json",
        "aux",
        "ui/lpt9.bin",
        "prn.",
    ] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            !invalid_reasons(&violations, path).is_empty(),
            "路径 {path} 应被判为非法（保留名/尾点）: {violations:?}"
        );
    }
    // 只是以保留名开头的普通文件名不应被误杀。
    for path in ["ui/console.js", "ui/nullable.json", "ui/common.css"] {
        let pkg = manifest(path, vec![file(path, b"x")]);
        let violations = validate_manifest(&pkg, &PackageLimits::default());
        assert!(
            violations.is_empty(),
            "路径 {path} 是合法文件名，不应报错: {violations:?}"
        );
    }
}

#[test]
fn duplicate_paths_rejected() {
    let pkg = manifest(
        "ui/App.js",
        vec![file("ui/App.js", b"a"), file("ui/App.js", b"a")],
    );
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::DuplicatePath { path } if path == "ui/App.js"
        )),
        "重复路径应被拒绝: {violations:?}"
    );
}

#[test]
fn entry_must_exist_in_files() {
    let mut pkg = simple_manifest();
    pkg.entry = "ui/Missing.js".to_owned();
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert_eq!(
        violations,
        vec![PackageViolation::EntryNotFound {
            entry: "ui/Missing.js".to_owned()
        }]
    );
}

#[test]
fn too_many_files_rejected() {
    let pkg = manifest(
        "ui/App.js",
        vec![file("ui/App.js", b"a"), file("ui/b.js", b"b")],
    );
    let limits = PackageLimits {
        max_files: 1,
        ..PackageLimits::default()
    };
    let violations = validate_manifest(&pkg, &limits);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::TooManyFiles { count: 2, limit: 1 }
        )),
        "文件数超限应被拒绝: {violations:?}"
    );
}

#[test]
fn single_file_size_limit_enforced() {
    let pkg = manifest("ui/App.js", vec![file("ui/App.js", b"0123456789")]);
    let limits = PackageLimits {
        max_file_bytes: 4,
        ..PackageLimits::default()
    };
    let violations = validate_manifest(&pkg, &limits);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::FileTooLarge { path, size: 10, limit: 4 } if path == "ui/App.js"
        )),
        "单文件超限应被拒绝: {violations:?}"
    );
}

#[test]
fn total_size_limit_enforced() {
    let pkg = manifest(
        "ui/App.js",
        vec![file("ui/App.js", b"012345"), file("ui/b.js", b"012345")],
    );
    let limits = PackageLimits {
        max_total_bytes: 8,
        ..PackageLimits::default()
    };
    let violations = validate_manifest(&pkg, &limits);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::PackageTooLarge {
                total: 12,
                limit: 8
            }
        )),
        "整包超限应被拒绝: {violations:?}"
    );
}

#[test]
fn declared_total_must_match_file_sizes() {
    let mut pkg = simple_manifest();
    pkg.total_bytes += 1;
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::TotalMismatch { declared, actual }
                if *declared == pkg.total_bytes && *actual == pkg.total_bytes - 1
        )),
        "总体积不一致应被报告: {violations:?}"
    );
}

#[test]
fn path_length_and_depth_limits_enforced() {
    let long = format!("ui/{}.js", "a".repeat(64));
    let pkg = manifest(&long, vec![file(&long, b"x")]);
    let limits = PackageLimits {
        max_path_len: 16,
        ..PackageLimits::default()
    };
    let violations = validate_manifest(&pkg, &limits);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::PathTooLong { len, limit: 16, .. } if *len == long.len()
        )),
        "路径过长应被拒绝: {violations:?}"
    );

    let deep = "a/b/c/d.js";
    let pkg = manifest(deep, vec![file(deep, b"x")]);
    let limits = PackageLimits {
        max_path_depth: 3,
        ..PackageLimits::default()
    };
    let violations = validate_manifest(&pkg, &limits);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::PathTooDeep {
                depth: 4,
                limit: 3,
                ..
            }
        )),
        "路径过深应被拒绝: {violations:?}"
    );
}

#[test]
fn manifest_identity_fields_must_parse() {
    let mut pkg = simple_manifest();
    pkg.plugin_id = "Rein Demo".to_owned();
    pkg.version = "2.0".to_owned();
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    let reasons: Vec<&'static str> = violations
        .iter()
        .filter_map(|violation| match violation {
            PackageViolation::LimitExceeded { reason } => Some(*reason),
            _ => None,
        })
        .collect();
    assert_eq!(
        reasons.len(),
        2,
        "应同时报出两个身份字段问题: {violations:?}"
    );
    assert!(reasons.iter().any(|reason| reason.contains("plugin_id")));
    assert!(reasons.iter().any(|reason| reason.contains("version")));
}

#[test]
fn verify_files_detects_hash_mismatch() {
    let pkg = manifest("ui/App.js", vec![file("ui/App.js", b"original")]);
    let violations = verify_files(&pkg, &[("ui/App.js", b"tampered")]);
    assert!(
        contains_where(&violations, |violation| matches!(
            violation,
            PackageViolation::HashMismatch { path } if path == "ui/App.js"
        )),
        "内容被改应报哈希不匹配: {violations:?}"
    );
}

#[test]
fn verify_files_detects_size_mismatch() {
    let declared = file("ui/App.js", b"abc");
    let mut wrong = declared.clone();
    wrong.size += 5;
    let pkg = manifest("ui/App.js", vec![wrong]);
    // 哈希与内容一致，只有声明的 size 不对：应只报 SizeMismatch。
    let violations = verify_files(&pkg, &[("ui/App.js", b"abc")]);
    assert_eq!(
        violations,
        vec![PackageViolation::SizeMismatch {
            path: "ui/App.js".to_owned(),
            declared: 8,
            actual: 3,
        }]
    );
}

#[test]
fn verify_files_detects_missing_and_unexpected_files() {
    let pkg = manifest("ui/App.js", vec![file("ui/App.js", b"a")]);
    let violations = verify_files(&pkg, &[]);
    assert_eq!(
        violations,
        vec![PackageViolation::MissingFile {
            path: "ui/App.js".to_owned()
        }]
    );

    let violations = verify_files(&pkg, &[("ui/App.js", b"a"), ("ui/injected.js", b"evil")]);
    assert_eq!(
        violations,
        vec![PackageViolation::UnexpectedFile {
            path: "ui/injected.js".to_owned()
        }]
    );
}

#[test]
fn verify_files_reports_all_problems_at_once() {
    let pkg = manifest(
        "ui/App.js",
        vec![
            file("ui/App.js", b"a"),
            file("ui/b.js", b"b"),
            file("ui/missing.js", b"m"),
            file("ui/short.js", b"12345"),
        ],
    );
    let violations = verify_files(
        &pkg,
        &[
            ("ui/App.js", b"a"),
            ("ui/b.js", b"X"),
            ("ui/short.js", b"12"),
            ("ui/extra.js", b"x"),
        ],
    );
    // 一次拿到全部问题：哈希不匹配、缺失、大小不匹配（截断必然同时破哈希）、多余。
    assert_eq!(violations.len(), 5, "应一次报告全部问题: {violations:?}");
    assert!(violations.contains(&PackageViolation::HashMismatch {
        path: "ui/b.js".to_owned()
    }));
    assert!(violations.contains(&PackageViolation::MissingFile {
        path: "ui/missing.js".to_owned()
    }));
    assert!(violations.contains(&PackageViolation::SizeMismatch {
        path: "ui/short.js".to_owned(),
        declared: 5,
        actual: 2,
    }));
    assert!(violations.contains(&PackageViolation::HashMismatch {
        path: "ui/short.js".to_owned()
    }));
    assert!(violations.contains(&PackageViolation::UnexpectedFile {
        path: "ui/extra.js".to_owned()
    }));
}

#[test]
fn empty_file_is_valid() {
    let pkg = manifest("empty.txt", vec![file("empty.txt", b"")]);
    assert_eq!(pkg.files[0].sha256, EMPTY_SHA256);
    assert_eq!(pkg.files[0].size, 0);
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(violations.is_empty(), "空文件应合法: {violations:?}");
    let violations = verify_files(&pkg, &[("empty.txt", b"")]);
    assert!(violations.is_empty(), "空文件应校验通过: {violations:?}");
}

#[test]
fn limits_default_matches_constant() {
    assert_eq!(PackageLimits::default(), DEFAULT_LIMITS);
    assert_eq!(DEFAULT_LIMITS.max_files, 2_048);
    assert_eq!(DEFAULT_LIMITS.max_file_bytes, 8 * 1024 * 1024);
    assert_eq!(DEFAULT_LIMITS.max_total_bytes, 64 * 1024 * 1024);
    assert_eq!(DEFAULT_LIMITS.max_path_len, 256);
    assert_eq!(DEFAULT_LIMITS.max_path_depth, 16);
}

#[test]
fn manifest_deserializes_from_json_and_validates() {
    let json = r#"{
        "plugin_id": "rein.timetable",
        "version": "2.0.0",
        "entry": "ui/App.js",
        "files": [
            { "path": "ui/App.js", "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "size": 3 }
        ],
        "total_bytes": 3
    }"#;
    let pkg: PackageManifest = serde_json::from_str(json).expect("清单 JSON 应可解析");
    assert_eq!(pkg.plugin_id, "rein.timetable");
    let violations = validate_manifest(&pkg, &PackageLimits::default());
    assert!(violations.is_empty(), "JSON 清单应通过校验: {violations:?}");
    let violations = verify_files(&pkg, &[("ui/App.js", b"abc")]);
    assert!(violations.is_empty(), "JSON 清单字节应一致: {violations:?}");
}
