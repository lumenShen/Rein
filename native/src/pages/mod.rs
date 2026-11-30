pub(crate) mod ai;
pub(crate) mod campus;
pub(crate) mod home;
pub(crate) mod ledger;
pub(crate) mod settings;
pub(crate) mod sports;

use gpui_kit::{AnyElement, Context, Window};

use crate::app::ReinApp;
use crate::route::Route;

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    match route {
        Route::Home
        | Route::Nutrition
        | Route::NutritionAdjust
        | Route::NutritionFoods
        | Route::NutritionRecipes
        | Route::Todos
        | Route::Program
        | Route::ProgramWrapup => home::render(route, app, window, cx),
        Route::Sports
        | Route::SportsSettings
        | Route::SportsSettingsRun
        | Route::SportsSettingsCourse
        | Route::SportsPlans
        | Route::SportsPlanDetail
        | Route::SportsPlanEdit
        | Route::SportsExercises
        | Route::SportsRecords
        | Route::Focus
        | Route::Record
        | Route::SessionRun => sports::render(route, app, window, cx),
        Route::Ai
        | Route::AiModels
        | Route::AiKnowledge
        | Route::AiFiles
        | Route::AiKnowledgeFiles
        | Route::AiFilesUsage
        | Route::AiFilesUsageLarge
        | Route::VoiceLayouts
        | Route::Me
        | Route::MeFolder
        | Route::MeProgram => ai::render(route, app, window, cx),
        Route::Ledger => ledger::render(route, app, window, cx),
        Route::CampusSchedule
        | Route::CampusSettings
        | Route::CampusProgram
        | Route::CampusCourseSelect
        | Route::CampusGrabTasks => campus::render(route, app, window, cx),
        Route::Settings
        | Route::SettingsApps
        | Route::SettingsAppsExternal
        | Route::SettingsAppearance
        | Route::SettingsFeatures
        | Route::SettingsFloat
        | Route::SettingsSync
        | Route::SettingsHealth
        | Route::SettingsUpdate
        | Route::SettingsPerf => settings::render(route, app, window, cx),
    }
}
