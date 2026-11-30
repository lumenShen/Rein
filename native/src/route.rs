use gpui_kit::assets::IconName;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Route {
    Home,
    Sports,
    SportsSettings,
    SportsSettingsRun,
    SportsSettingsCourse,
    Ai,
    AiModels,
    AiKnowledge,
    AiFiles,
    AiKnowledgeFiles,
    AiFilesUsage,
    AiFilesUsageLarge,
    Me,
    MeFolder,
    MeProgram,
    Settings,
    SettingsApps,
    SettingsAppsExternal,
    SettingsAppearance,
    SettingsFeatures,
    SettingsFloat,
    SettingsSync,
    SettingsHealth,
    SettingsUpdate,
    SettingsPerf,
    Focus,
    Todos,
    Nutrition,
    NutritionAdjust,
    NutritionFoods,
    NutritionRecipes,
    Program,
    ProgramWrapup,
    Ledger,
    SportsPlans,
    SportsPlanDetail,
    SportsPlanEdit,
    SportsExercises,
    SportsRecords,
    CampusSchedule,
    CampusSettings,
    CampusProgram,
    CampusCourseSelect,
    CampusGrabTasks,
    Record,
    VoiceLayouts,
    SessionRun,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Layout {
    Grid,
    Wide,
    Fullscreen,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NavGroup {
    Home,
    Nutrition,
    Todos,
    Focus,
    Sports,
    Ledger,
    Campus,
    Ai,
    Record,
    Me,
    Settings,
}

impl Route {
    pub const ALL: [Self; 47] = [
        Self::Home,
        Self::Sports,
        Self::SportsSettings,
        Self::SportsSettingsRun,
        Self::SportsSettingsCourse,
        Self::Ai,
        Self::AiModels,
        Self::AiKnowledge,
        Self::AiFiles,
        Self::AiKnowledgeFiles,
        Self::AiFilesUsage,
        Self::AiFilesUsageLarge,
        Self::Me,
        Self::MeFolder,
        Self::MeProgram,
        Self::Settings,
        Self::SettingsApps,
        Self::SettingsAppsExternal,
        Self::SettingsAppearance,
        Self::SettingsFeatures,
        Self::SettingsFloat,
        Self::SettingsSync,
        Self::SettingsHealth,
        Self::SettingsUpdate,
        Self::SettingsPerf,
        Self::Focus,
        Self::Todos,
        Self::Nutrition,
        Self::NutritionAdjust,
        Self::NutritionFoods,
        Self::NutritionRecipes,
        Self::Program,
        Self::ProgramWrapup,
        Self::Ledger,
        Self::SportsPlans,
        Self::SportsPlanDetail,
        Self::SportsPlanEdit,
        Self::SportsExercises,
        Self::SportsRecords,
        Self::CampusSchedule,
        Self::CampusSettings,
        Self::CampusProgram,
        Self::CampusCourseSelect,
        Self::CampusGrabTasks,
        Self::Record,
        Self::VoiceLayouts,
        Self::SessionRun,
    ];

    pub fn path(self) -> &'static str {
        match self {
            Self::Home => "/",
            Self::Sports => "/sports",
            Self::SportsSettings => "/sports/settings",
            Self::SportsSettingsRun => "/sports/settings/run",
            Self::SportsSettingsCourse => "/sports/settings/course",
            Self::Ai => "/ai",
            Self::AiModels => "/ai/models",
            Self::AiKnowledge => "/ai/knowledge",
            Self::AiFiles => "/ai/files",
            Self::AiKnowledgeFiles => "/ai/knowledge/files",
            Self::AiFilesUsage => "/ai/files/space",
            Self::AiFilesUsageLarge => "/ai/files/space/large",
            Self::Me => "/me",
            Self::MeFolder => "/me/folder",
            Self::MeProgram => "/me/program",
            Self::Settings => "/settings",
            Self::SettingsApps => "/settings/apps",
            Self::SettingsAppsExternal => "/settings/apps/external",
            Self::SettingsAppearance => "/settings/appearance",
            Self::SettingsFeatures => "/settings/features",
            Self::SettingsFloat => "/settings/float",
            Self::SettingsSync => "/settings/sync",
            Self::SettingsHealth => "/settings/health",
            Self::SettingsUpdate => "/settings/update",
            Self::SettingsPerf => "/settings/perf",
            Self::Focus => "/focus",
            Self::Todos => "/todos",
            Self::Nutrition => "/nutrition",
            Self::NutritionAdjust => "/nutrition/adjust",
            Self::NutritionFoods => "/nutrition/foods",
            Self::NutritionRecipes => "/nutrition/recipes",
            Self::Program => "/program",
            Self::ProgramWrapup => "/program/wrapup",
            Self::Ledger => "/ledger",
            Self::SportsPlans => "/sports/plans",
            Self::SportsPlanDetail => "/sports/plans/detail",
            Self::SportsPlanEdit => "/sports/plans/edit",
            Self::SportsExercises => "/sports/exercises",
            Self::SportsRecords => "/sports/records",
            Self::CampusSchedule => "/campus/schedule",
            Self::CampusSettings => "/campus/settings",
            Self::CampusProgram => "/campus/program",
            Self::CampusCourseSelect => "/campus/course-select",
            Self::CampusGrabTasks => "/campus/grab-tasks",
            Self::Record => "/record",
            Self::VoiceLayouts => "/voice-layouts",
            Self::SessionRun => "/session/run",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Home => "今天",
            Self::Sports => "运动",
            Self::SportsSettings => "运动设置",
            Self::SportsSettingsRun => "跑步设置",
            Self::SportsSettingsCourse => "课程设置",
            Self::Ai => "AI",
            Self::AiModels => "管理模型",
            Self::AiKnowledge => "知识库",
            Self::AiFiles => "文件",
            Self::AiKnowledgeFiles => "文件库",
            Self::AiFilesUsage => "空间总览",
            Self::AiFilesUsageLarge => "大文件",
            Self::Me => "关于你",
            Self::MeFolder => "文件夹",
            Self::MeProgram => "程序数据",
            Self::Settings => "设置",
            Self::SettingsApps => "连接应用",
            Self::SettingsAppsExternal => "外部访问",
            Self::SettingsAppearance => "外观与性能",
            Self::SettingsFeatures => "打开或关闭功能",
            Self::SettingsFloat => "全局浮窗",
            Self::SettingsSync => "设备",
            Self::SettingsHealth => "健康数据",
            Self::SettingsUpdate => "软件更新",
            Self::SettingsPerf => "画质预览",
            Self::Focus => "专注",
            Self::Todos => "全部待办",
            Self::Nutrition => "营养全览",
            Self::NutritionAdjust => "饮食调整",
            Self::NutritionFoods => "饮食库",
            Self::NutritionRecipes => "食谱库",
            Self::Program => "健康方案",
            Self::ProgramWrapup => "结营成绩单",
            Self::Ledger => "记账",
            Self::SportsPlans => "全部课程",
            Self::SportsPlanDetail => "课程详情",
            Self::SportsPlanEdit => "编辑课程",
            Self::SportsExercises => "动作库",
            Self::SportsRecords => "全部运动记录",
            Self::CampusSchedule => "我的课表",
            Self::CampusSettings => "课表配置与设置",
            Self::CampusProgram => "培养方案",
            Self::CampusCourseSelect => "选课",
            Self::CampusGrabTasks => "抢课任务",
            Self::Record => "录音",
            Self::VoiceLayouts => "语音版式对照",
            Self::SessionRun => "跑步",
        }
    }

    pub fn icon(self) -> IconName {
        match self {
            Self::Home => IconName::House,
            Self::Sports
            | Self::SportsSettings
            | Self::SportsSettingsRun
            | Self::SportsSettingsCourse
            | Self::SportsPlans
            | Self::SportsPlanDetail
            | Self::SportsPlanEdit
            | Self::SportsExercises
            | Self::SportsRecords
            | Self::SessionRun => IconName::Dumbbell,
            Self::Ai | Self::AiModels => IconName::Sparkles,
            Self::AiKnowledge | Self::AiFiles | Self::AiKnowledgeFiles => IconName::FolderOpen,
            Self::AiFilesUsage | Self::AiFilesUsageLarge => IconName::Database,
            Self::Me => IconName::User,
            Self::MeFolder => IconName::Folder,
            Self::MeProgram => IconName::Database,
            Self::Settings => IconName::Settings,
            Self::SettingsApps | Self::SettingsAppsExternal => IconName::Link,
            Self::SettingsAppearance | Self::SettingsPerf => IconName::Palette,
            Self::SettingsFeatures => IconName::ToggleLeft,
            Self::SettingsFloat => IconName::Pin,
            Self::SettingsSync => IconName::MonitorSmartphone,
            Self::SettingsHealth => IconName::HeartPulse,
            Self::SettingsUpdate => IconName::RefreshCw,
            Self::Focus => IconName::Timer,
            Self::Todos => IconName::ListTodo,
            Self::Nutrition | Self::NutritionAdjust => IconName::Utensils,
            Self::NutritionFoods => IconName::BookOpen,
            Self::NutritionRecipes => IconName::ChefHat,
            Self::Program | Self::ProgramWrapup => IconName::Target,
            Self::Ledger => IconName::Wallet,
            Self::CampusSchedule | Self::CampusSettings | Self::CampusProgram => {
                IconName::CalendarDays
            }
            Self::CampusCourseSelect | Self::CampusGrabTasks => IconName::Zap,
            Self::Record => IconName::AudioLines,
            Self::VoiceLayouts => IconName::Mic,
        }
    }

    pub fn layout(self) -> Layout {
        match self {
            Self::Home
            | Self::Ai
            | Self::AiKnowledge
            | Self::AiFiles
            | Self::AiKnowledgeFiles
            | Self::Todos
            | Self::CampusSchedule
            | Self::CampusCourseSelect
            | Self::CampusGrabTasks
            | Self::SettingsPerf => Layout::Wide,
            Self::VoiceLayouts | Self::SessionRun => Layout::Fullscreen,
            _ => Layout::Grid,
        }
    }

    pub fn nav_group(self) -> Option<NavGroup> {
        match self {
            Self::Home => Some(NavGroup::Home),
            Self::Nutrition
            | Self::NutritionAdjust
            | Self::NutritionFoods
            | Self::NutritionRecipes => Some(NavGroup::Nutrition),
            Self::Todos => Some(NavGroup::Todos),
            Self::Focus => Some(NavGroup::Focus),
            Self::Sports
            | Self::SportsSettings
            | Self::SportsSettingsRun
            | Self::SportsSettingsCourse
            | Self::SportsPlans
            | Self::SportsPlanDetail
            | Self::SportsPlanEdit
            | Self::SportsExercises
            | Self::SportsRecords
            | Self::SessionRun => Some(NavGroup::Sports),
            Self::Ledger => Some(NavGroup::Ledger),
            Self::CampusSchedule
            | Self::CampusSettings
            | Self::CampusProgram
            | Self::CampusCourseSelect
            | Self::CampusGrabTasks => Some(NavGroup::Campus),
            Self::Ai
            | Self::AiModels
            | Self::AiKnowledge
            | Self::AiFiles
            | Self::AiKnowledgeFiles
            | Self::AiFilesUsage
            | Self::AiFilesUsageLarge => Some(NavGroup::Ai),
            Self::Record | Self::VoiceLayouts => Some(NavGroup::Record),
            Self::Me | Self::MeFolder | Self::MeProgram => Some(NavGroup::Me),
            Self::Settings
            | Self::SettingsApps
            | Self::SettingsAppsExternal
            | Self::SettingsAppearance
            | Self::SettingsFeatures
            | Self::SettingsFloat
            | Self::SettingsSync
            | Self::SettingsHealth
            | Self::SettingsUpdate
            | Self::SettingsPerf => Some(NavGroup::Settings),
            Self::Program | Self::ProgramWrapup => Some(NavGroup::Home),
        }
    }

    pub fn back(self) -> bool {
        !matches!(
            self,
            Self::Home | Self::Ai | Self::SessionRun | Self::VoiceLayouts
        )
    }

    pub fn from_path(path: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|route| route.path() == path)
    }

    /// 对应 `src/plugins/builtin/*.ts` 的模块归属：关闭功能模块时拦截路由并隐藏入口。
    pub fn owner_feature(self) -> Option<&'static str> {
        match self {
            Self::Nutrition
            | Self::NutritionAdjust
            | Self::NutritionFoods
            | Self::NutritionRecipes => Some("nutrition"),
            Self::Ledger => Some("ledger"),
            Self::Focus => Some("focus"),
            Self::Record => Some("record"),
            Self::VoiceLayouts => Some("voice"),
            Self::SettingsSync => Some("sync"),
            Self::Sports
            | Self::SportsSettings
            | Self::SportsSettingsRun
            | Self::SportsSettingsCourse
            | Self::SportsPlans
            | Self::SportsPlanDetail
            | Self::SportsPlanEdit
            | Self::SportsExercises
            | Self::SportsRecords
            | Self::SessionRun => Some("sports"),
            Self::CampusSchedule | Self::CampusSettings | Self::CampusProgram => Some("campus"),
            Self::CampusCourseSelect | Self::CampusGrabTasks => Some("campus-grab"),
            Self::Program | Self::ProgramWrapup => Some("program"),
            _ => None,
        }
    }

    pub fn owner_feature_name(self) -> Option<&'static str> {
        match self.owner_feature()? {
            "nutrition" => Some("营养"),
            "ledger" => Some("记账"),
            "focus" => Some("专注"),
            "record" => Some("录音"),
            "voice" => Some("语音"),
            "sync" => Some("设备"),
            "sports" => Some("运动"),
            "campus" => Some("课表"),
            "campus-grab" => Some("抢课"),
            "program" => Some("健康方案"),
            _ => None,
        }
    }

    pub fn command_group(self) -> &'static str {
        match self {
            Self::Home | Self::Todos | Self::Focus | Self::Record => "今天",
            Self::Sports
            | Self::SportsSettings
            | Self::SportsSettingsRun
            | Self::SportsSettingsCourse
            | Self::SportsPlans
            | Self::SportsPlanDetail
            | Self::SportsPlanEdit
            | Self::SportsExercises
            | Self::SportsRecords
            | Self::SessionRun => "运动",
            Self::Ai
            | Self::AiModels
            | Self::AiKnowledge
            | Self::AiFiles
            | Self::AiKnowledgeFiles
            | Self::AiFilesUsage
            | Self::AiFilesUsageLarge
            | Self::VoiceLayouts => "AI",
            Self::Nutrition
            | Self::NutritionAdjust
            | Self::NutritionFoods
            | Self::NutritionRecipes => "营养",
            Self::Program | Self::ProgramWrapup => "健康方案",
            Self::Ledger => "记账",
            Self::CampusSchedule
            | Self::CampusSettings
            | Self::CampusProgram
            | Self::CampusCourseSelect
            | Self::CampusGrabTasks => "课表",
            Self::Me | Self::MeFolder | Self::MeProgram => "关于你",
            Self::Settings
            | Self::SettingsApps
            | Self::SettingsAppsExternal
            | Self::SettingsAppearance
            | Self::SettingsFeatures
            | Self::SettingsFloat
            | Self::SettingsSync
            | Self::SettingsHealth
            | Self::SettingsUpdate
            | Self::SettingsPerf => "设置",
        }
    }

    pub fn keywords(self) -> &'static str {
        match self {
            Self::Home => "主页 总览 便当 脊柱 home today",
            Self::Todos => "任务 日程 待办 todo schedule",
            Self::Focus => "番茄钟 计时 专注 pomodoro timer",
            Self::Nutrition => "饮食 热量 蛋白质 碳水 脂肪 nutrition calories",
            Self::NutritionFoods => "食物 卡路里 饮食库 food",
            Self::NutritionRecipes => "食谱 菜单 recipe",
            Self::Program => "健康方案 周期 减脂 增肌 program",
            Self::Ledger => "账本 收支 预算 花销 记账 ledger money",
            Self::Sports => "运动 训练 锻炼 跑步 sports workout",
            Self::SportsPlans => "训练计划 课程 plans",
            Self::SportsExercises => "动作库 器械 肌群 exercise",
            Self::SportsRecords => "运动记录 历史 负荷 records",
            Self::CampusSchedule => "课程表 上课 教务 课表 campus timetable",
            Self::CampusProgram => "学分 培养方案 毕业 program",
            Self::CampusCourseSelect | Self::CampusGrabTasks => "选课 抢课 教务 grab",
            Self::Ai => "聊天 对话 助手 ai chat",
            Self::AiModels => "模型 密钥 服务商 语音 models provider",
            Self::AiKnowledge => "记忆 知识库 向量 memory kb",
            Self::AiFiles => "文件 附件 空间 files",
            Self::Record => "录音 麦克风 record audio",
            Self::Me => "个人 资料 档案 关于你 profile me",
            Self::Settings => "偏好 配置 设置 settings",
            Self::SettingsAppearance => "主题 暗色 亮色 画质 动效 theme dark light",
            Self::SettingsFeatures => "插件 模块 开关 features plugins",
            Self::SettingsSync => "多设备 同步 配对 sync devices",
            Self::SettingsUpdate => "版本 检查更新 update",
            _ => "",
        }
    }

    pub fn primary_shortcut(self) -> Option<&'static str> {
        match self {
            Self::Home => Some("ctrl-1"),
            Self::Sports => Some("ctrl-2"),
            Self::Ai => Some("ctrl-3"),
            Self::Me => Some("ctrl-4"),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn all_vue_routes_have_unique_native_paths() {
        let paths: HashSet<&str> = Route::ALL.into_iter().map(Route::path).collect();
        assert_eq!(Route::ALL.len(), 47);
        assert_eq!(paths.len(), Route::ALL.len());
        for route in Route::ALL {
            assert_eq!(Route::from_path(route.path()), Some(route));
        }
    }

    #[test]
    fn primary_navigation_matches_desktop_rail() {
        assert_eq!(NavGroup::ALL.len(), 10);
        assert_eq!(NavGroup::Home.route(), Route::Home);
        assert_eq!(NavGroup::Campus.route(), Route::CampusSchedule);
        assert_eq!(NavGroup::Settings.route(), Route::Settings);
    }

    #[test]
    fn feature_guard_and_command_groups_cover_all_routes() {
        for route in Route::ALL {
            assert!(!route.command_group().is_empty());
            if route.owner_feature().is_some() {
                assert!(route.owner_feature_name().is_some());
            }
        }
        assert_eq!(Route::Ledger.owner_feature(), Some("ledger"));
        assert_eq!(Route::CampusGrabTasks.owner_feature(), Some("campus-grab"));
        assert_eq!(Route::Home.owner_feature(), None);
        assert_eq!(NavGroup::Sports.feature_id(), Some("sports"));
        assert_eq!(NavGroup::Home.feature_id(), None);
    }
}

impl NavGroup {
    pub const ALL: [Self; 10] = [
        Self::Home,
        Self::Nutrition,
        Self::Todos,
        Self::Focus,
        Self::Sports,
        Self::Ledger,
        Self::Campus,
        Self::Ai,
        Self::Me,
        Self::Settings,
    ];

    pub fn route(self) -> Route {
        match self {
            Self::Home => Route::Home,
            Self::Nutrition => Route::Nutrition,
            Self::Todos => Route::Todos,
            Self::Focus => Route::Focus,
            Self::Sports => Route::Sports,
            Self::Ledger => Route::Ledger,
            Self::Campus => Route::CampusSchedule,
            Self::Ai => Route::Ai,
            Self::Record => Route::Record,
            Self::Me => Route::Me,
            Self::Settings => Route::Settings,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Home => "总览",
            Self::Nutrition => "营养",
            Self::Todos => "待办",
            Self::Focus => "专注",
            Self::Sports => "运动",
            Self::Ledger => "记账",
            Self::Campus => "课表",
            Self::Ai => "AI",
            Self::Record => "录音",
            Self::Me => "关于你",
            Self::Settings => "设置",
        }
    }

    pub fn feature_id(self) -> Option<&'static str> {
        match self {
            Self::Nutrition => Some("nutrition"),
            Self::Focus => Some("focus"),
            Self::Sports => Some("sports"),
            Self::Ledger => Some("ledger"),
            Self::Campus => Some("campus"),
            Self::Record => Some("record"),
            _ => None,
        }
    }
}
