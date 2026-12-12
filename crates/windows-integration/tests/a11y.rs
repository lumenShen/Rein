//! 无障碍语义层与审计器的纯模型测试。
//!
//! 不调用 Win32、不做 UIA 暴露：这些测试验证的是「声明契约」与审计规则本身。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_windows_integration::a11y::{
    A11yIssue, A11yNode, A11yRole, A11yState, audit, window_node,
};
use rein_windows_integration::window::{Rect, WindowMode, WindowPlacement};

/// 可聚焦且启用的按钮，避免每个用例重复写状态。
fn button(id: &str, name: &str) -> A11yNode {
    A11yNode::new(id, A11yRole::Button, name).with_state(A11yState::interactive())
}

/// 一棵各角色都合法的最小界面树。
fn legal_tree() -> A11yNode {
    let nav = A11yNode::new("nav", A11yRole::Group, "")
        .with_child(button("nav.agenda", "日程"))
        .with_child(button("nav.timer", "番茄钟"));

    let agenda = A11yNode::new("agenda", A11yRole::List, "").with_child(
        A11yNode::new("agenda.standup", A11yRole::ListItem, "站会").with_state(A11yState {
            selected: true,
            ..A11yState::interactive()
        }),
    );

    let search = A11yNode::new("search", A11yRole::TextField, "搜索")
        .with_value("站会")
        .with_state(A11yState::interactive());

    let status = A11yNode::new("status", A11yRole::Status, "已同步").with_state(A11yState {
        enabled: true,
        ..A11yState::default()
    });

    A11yNode::new("win:main", A11yRole::Window, "Rein")
        .with_child(nav)
        .with_child(agenda)
        .with_child(search)
        .with_child(status)
}

#[test]
fn valid_tree_has_no_issues() {
    let issues = audit(&legal_tree());

    assert!(issues.is_empty(), "合法树不应报出问题: {issues:?}");
}

#[test]
fn button_with_blank_name_reports_missing_name() {
    let tree = A11yNode::new("win", A11yRole::Window, "Rein")
        .with_child(button("save", "   ").with_state(A11yState::interactive()));

    let issues = audit(&tree);

    assert!(
        issues.iter().any(|issue| matches!(
            issue,
            A11yIssue::MissingName { id, role } if id == "save" && *role == A11yRole::Button
        )),
        "应报告缺失名称: {issues:?}"
    );
    // 可聚焦的无名控件同时命中 FocusableWithoutName：审计按规则逐条报，不合并。
    assert!(
        issues.contains(&A11yIssue::FocusableWithoutName {
            id: "save".to_owned()
        }),
        "同一次审计应报出全部相关规则: {issues:?}"
    );
    assert_eq!(issues.len(), 2, "不应夹带其他问题: {issues:?}");
}

#[test]
fn container_roles_may_omit_name() {
    for role in [
        A11yRole::Window,
        A11yRole::Dialog,
        A11yRole::Group,
        A11yRole::List,
        A11yRole::Separator,
        A11yRole::Image,
    ] {
        let node = A11yNode::new("n", role, "  ");

        let issues = audit(&node);

        assert!(
            issues.is_empty(),
            "{role:?} 允许没有名字，不应误报: {issues:?}"
        );
    }
}

#[test]
fn empty_id_is_reported() {
    let node = A11yNode::new("   ", A11yRole::Group, "");

    let issues = audit(&node);

    assert_eq!(
        issues,
        vec![A11yIssue::EmptyId {
            role: A11yRole::Group
        }]
    );
}

#[test]
fn duplicate_id_reports_count() {
    let tree = A11yNode::new("win", A11yRole::Window, "Rein").with_child(
        A11yNode::new("list", A11yRole::List, "")
            .with_child(
                A11yNode::new("row", A11yRole::ListItem, "第一行")
                    .with_state(A11yState::interactive()),
            )
            .with_child(
                A11yNode::new("row", A11yRole::ListItem, "第二行")
                    .with_state(A11yState::interactive()),
            ),
    );

    let issues = audit(&tree);

    assert_eq!(
        issues,
        vec![A11yIssue::DuplicateId {
            id: "row".to_owned(),
            count: 2
        }],
        "重复 id 只应报一条并给出出现次数"
    );
}

#[test]
fn focusable_without_name_is_reported_even_for_name_optional_roles() {
    // Image 不要求名字，但一旦声明为可聚焦，就必须有名字可读。
    let node = A11yNode::new("icon", A11yRole::Image, "").with_state(A11yState {
        focusable: true,
        ..A11yState::default()
    });

    let issues = audit(&node);

    assert_eq!(
        issues,
        vec![A11yIssue::FocusableWithoutName {
            id: "icon".to_owned()
        }]
    );
}

#[test]
fn text_field_without_value_is_reported() {
    let node =
        A11yNode::new("search", A11yRole::TextField, "搜索").with_state(A11yState::interactive());

    let issues = audit(&node);

    assert_eq!(
        issues,
        vec![A11yIssue::TextFieldWithoutValue {
            id: "search".to_owned()
        }]
    );
}

#[test]
fn text_field_with_blank_value_counts_as_missing() {
    // 前端桥接里「字段缺省」常被序列化成空串，只查 None 会漏掉最常见的形式。
    for blank in ["", "   ", "\t"] {
        let node = A11yNode::new("search", A11yRole::TextField, "搜索")
            .with_value(blank)
            .with_state(A11yState::interactive());

        let issues = audit(&node);

        assert_eq!(
            issues,
            vec![A11yIssue::TextFieldWithoutValue {
                id: "search".to_owned()
            }],
            "空白值 {blank:?} 应视作缺失"
        );
    }

    // 反过来，有内容的值必须通过。
    let filled = A11yNode::new("search", A11yRole::TextField, "搜索")
        .with_value("站会")
        .with_state(A11yState::interactive());
    assert!(audit(&filled).is_empty(), "有值的文本框不应报错");
}

#[test]
fn interactive_role_that_is_not_focusable_is_unreachable() {
    let node = A11yNode::new("save", A11yRole::Button, "保存").with_state(A11yState {
        enabled: true,
        focusable: false,
        ..A11yState::default()
    });

    let issues = audit(&node);

    assert_eq!(
        issues,
        vec![A11yIssue::UnreachableByKeyboard {
            id: "save".to_owned()
        }]
    );
}

#[test]
fn multiple_focused_nodes_report_every_id() {
    let tree = A11yNode::new("win", A11yRole::Window, "Rein")
        .with_child(button("a", "甲").with_state(A11yState {
            focused: true,
            ..A11yState::interactive()
        }))
        .with_child(button("b", "乙").with_state(A11yState {
            focused: true,
            ..A11yState::interactive()
        }));

    let issues = audit(&tree);

    assert_eq!(
        issues,
        vec![A11yIssue::MultipleFocus {
            ids: vec!["a".to_owned(), "b".to_owned()]
        }],
        "应一次列出全部持有焦点的 id（先序）"
    );

    // 单个焦点是正常状态。
    let single = A11yNode::new("win", A11yRole::Window, "Rein").with_child(
        button("a", "甲").with_state(A11yState {
            focused: true,
            ..A11yState::interactive()
        }),
    );
    assert!(audit(&single).is_empty(), "单个焦点不应报错");
}

#[test]
fn progress_bar_value_must_be_integer_in_range() {
    let over = A11yNode::new("progress", A11yRole::ProgressBar, "进度").with_value("150");
    assert_eq!(
        audit(&over),
        vec![A11yIssue::ProgressBarWithoutValue {
            id: "progress".to_owned()
        }],
        "超出 0..=100 应违规"
    );

    let valid = A11yNode::new("progress", A11yRole::ProgressBar, "进度").with_value("80");
    assert!(audit(&valid).is_empty(), "80 应合法");

    for boundary in ["0", "100", " 42 "] {
        let node = A11yNode::new("progress", A11yRole::ProgressBar, "进度").with_value(boundary);
        assert!(audit(&node).is_empty(), "边界值 {boundary:?} 应合法");
    }

    // 缺失、非数字、带单位都不接受：裸整数是跨端契约。
    for bad in ["", "80%", "abc", "-1", "101"] {
        let node = A11yNode::new("progress", A11yRole::ProgressBar, "进度").with_value(bad);
        assert_eq!(
            audit(&node),
            vec![A11yIssue::ProgressBarWithoutValue {
                id: "progress".to_owned()
            }],
            "值 {bad:?} 应违规"
        );
    }
}

#[test]
fn checked_state_on_non_toggle_is_reported() {
    let wrong = button("save", "保存").with_state(A11yState {
        checked: Some(true),
        ..A11yState::interactive()
    });
    assert_eq!(
        audit(&wrong),
        vec![A11yIssue::CheckedOnNonToggle {
            id: "save".to_owned()
        }]
    );

    // 开关按钮带勾选状态是合法的，两种取值都可以。
    for checked in [true, false] {
        let toggle =
            A11yNode::new("notify", A11yRole::ToggleButton, "通知").with_state(A11yState {
                checked: Some(checked),
                ..A11yState::interactive()
            });
        assert!(
            audit(&toggle).is_empty(),
            "开关按钮 checked={checked} 应合法"
        );
    }
}

#[test]
fn describe_renders_role_name_and_increasing_indent() {
    let tree = A11yNode::new("win", A11yRole::Window, "Rein").with_child(
        A11yNode::new("nav", A11yRole::Group, "").with_child(
            A11yNode::new("save", A11yRole::Button, "保存")
                .with_value("v")
                .with_state(A11yState::interactive()),
        ),
    );

    let text = tree.describe();
    let lines: Vec<&str> = text.lines().collect();

    assert_eq!(lines.len(), 3, "每行一个节点: {text}");
    assert!(
        lines[0].starts_with("Window \"Rein\"") && lines[0].contains("[id=win]"),
        "根行格式不符: {}",
        lines[0]
    );
    assert!(
        lines[1].starts_with("  Group \"\"") && lines[1].contains("[id=nav]"),
        "第二层应缩进 2 空格: {}",
        lines[1]
    );
    assert!(
        lines[2].starts_with("    Button \"保存\""),
        "第三层应缩进 4 空格: {}",
        lines[2]
    );
    assert!(
        lines[2].contains("[value=v]"),
        "值应出现在行内: {}",
        lines[2]
    );
    assert!(
        lines[2].contains("[state=focusable]"),
        "状态标记应出现在行内: {}",
        lines[2]
    );
    assert!(text.ends_with('\n'), "describe 每行都以换行结尾");
}

#[test]
fn describe_escapes_quotes_so_one_line_stays_one_node() {
    let node = A11yNode::new("q", A11yRole::Text, "他说\"你好\"\n第二行");

    let text = node.describe();

    assert_eq!(text.lines().count(), 1, "换行与引号必须被转义: {text}");
    assert!(text.contains("\\\""), "引号应转义: {text}");
    assert!(text.contains("\\n"), "换行应转义: {text}");
}

#[test]
fn find_and_flatten_follow_depth_first_order() {
    let tree = A11yNode::new("a", A11yRole::Window, "Rein")
        .with_child(A11yNode::new("b", A11yRole::Group, "").with_child(button("d", "丁")))
        .with_child(A11yNode::new("c", A11yRole::Group, "").with_child(button("e", "戊")));

    let ids: Vec<&str> = tree.flatten().iter().map(|node| node.id.as_str()).collect();
    assert_eq!(ids, vec!["a", "b", "d", "c", "e"], "先序深度优先");

    assert_eq!(tree.find("e").map(|node| node.name.as_str()), Some("戊"));
    assert_eq!(tree.find("a").map(|node| node.id.as_str()), Some("a"));
    assert!(tree.find("missing").is_none());

    // find 的顺序与 flatten 一致：先序第一个同名节点。
    let duplicated = A11yNode::new("x", A11yRole::Group, "")
        .with_child(A11yNode::new("dup", A11yRole::Group, ""))
        .with_child(A11yNode::new("dup", A11yRole::Group, ""));
    let first = duplicated.find("dup").expect("先序第一个应命中");
    assert!(std::ptr::eq(first, &duplicated.children[0]));
}

#[test]
fn window_node_carries_app_name_and_placement_description() {
    let placement = WindowPlacement {
        window_id: "main".to_owned(),
        route: "/agenda".to_owned(),
        display_id: Some("primary".to_owned()),
        bounds: Rect {
            x: -10,
            y: 20,
            width: 800,
            height: 600,
        },
        mode: WindowMode::DesktopWidget,
        plugin_id: None,
        revision: 3,
    };

    let node = window_node("Rein", &placement);

    assert_eq!(node.id, "win:main");
    assert_eq!(node.role, A11yRole::Window);
    assert_eq!(node.name, "Rein");
    assert!(
        !node.state.focusable,
        "窗口级焦点由真实 UIA 维护，模型层不预设"
    );

    let description = node.description.as_deref().expect("窗口节点应带描述");
    for expected in [
        "x=-10",
        "y=20",
        "w=800",
        "h=600",
        "desktop_widget",
        "/agenda",
    ] {
        assert!(
            description.contains(expected),
            "描述缺少 {expected}: {description}"
        );
    }

    assert!(audit(&node).is_empty(), "窗口节点单独审计不应有问题");
}

#[test]
fn audit_reports_every_problem_at_once() {
    let tree = A11yNode::new("", A11yRole::Group, "")
        .with_child(A11yNode::new("progress", A11yRole::ProgressBar, "进度").with_value("150"));

    let issues = audit(&tree);

    assert!(
        issues.contains(&A11yIssue::EmptyId {
            role: A11yRole::Group
        }),
        "{issues:?}"
    );
    assert!(
        issues.contains(&A11yIssue::ProgressBarWithoutValue {
            id: "progress".to_owned()
        }),
        "{issues:?}"
    );
    assert_eq!(
        issues.len(),
        2,
        "应一次列全而不是遇到第一个就停: {issues:?}"
    );
}
