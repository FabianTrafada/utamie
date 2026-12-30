use adw::prelude::*;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::mpsc;
use std::time::Duration;

use crate::codex::client::{
    CodexClientError, CodexClientEvent, fetch_saved_usage, login_and_fetch_usage, logout_codex,
};
use crate::codex::usage::{CodexCardDisplay, CodexLimitDisplay, format_snapshot_for_card};
use crate::usage::ccusage::{
    CodexDailyUsage, CodexLocalUsage, CodexModelUsage, read_codex_local_usage,
};
use crate::usage::format_tokens;

pub struct CodexCard {
    root: gtk::Box,
}

#[derive(Debug, Clone, Copy)]
enum WorkerAction {
    Login,
    Logout,
    Refresh,
}

#[derive(Debug)]
enum UiMessage {
    Browser(String),
    Status(String),
    Usage(Box<DashboardPayload>),
    Disconnected(String),
    Error(String),
}

#[derive(Debug)]
struct DashboardPayload {
    limits: CodexCardDisplay,
    local: Option<CodexLocalUsage>,
}

#[derive(Clone)]
struct CodexCardWidgets {
    title_label: gtk::Label,
    account_label: gtk::Label,
    status_label: gtk::Label,
    limits_box: gtk::Box,
    local_box: gtk::Box,
    login_button: gtk::Button,
    refresh_button: gtk::Button,
    connected: Rc<Cell<bool>>,
}

impl CodexCard {
    pub fn new() -> Self {
        install_codex_css();

        let root = gtk::Box::builder()
            .orientation(gtk::Orientation::Vertical)
            .spacing(12)
            .margin_top(8)
            .margin_bottom(8)
            .margin_start(8)
            .margin_end(8)
            .build();

        let header = gtk::Box::builder()
            .orientation(gtk::Orientation::Horizontal)
            .spacing(12)
            .build();

        let identity = gtk::Box::builder()
            .orientation(gtk::Orientation::Vertical)
            .spacing(2)
            .hexpand(true)
            .build();

        let title_label = gtk::Label::builder()
            .label("Codex")
            .halign(gtk::Align::Start)
            .css_classes(["heading"])
            .build();

        let account_label = gtk::Label::builder()
            .label("Connect Codex to view limits")
            .halign(gtk::Align::Start)
            .wrap(true)
            .css_classes(["dim-label"])
            .build();

        let status_label = gtk::Label::builder()
            .label("Connect Codex to view limits")
            .halign(gtk::Align::Start)
            .wrap(true)
            .css_classes(["dim-label"])
            .build();

        identity.append(&title_label);
        identity.append(&account_label);

        let actions = gtk::Box::builder()
            .orientation(gtk::Orientation::Horizontal)
            .spacing(8)
            .halign(gtk::Align::End)
            .build();

        let login_button = gtk::Button::with_label("Login");
        let refresh_button = gtk::Button::with_label("Refresh");

        actions.append(&login_button);
        actions.append(&refresh_button);

        header.append(&identity);
        header.append(&actions);

        let limits_box = gtk::Box::builder()
            .orientation(gtk::Orientation::Vertical)
            .spacing(10)
            .build();

        let local_box = gtk::Box::builder()
            .orientation(gtk::Orientation::Vertical)
            .spacing(12)
            .build();

        root.append(&header);
        root.append(&status_label);
        root.append(&limits_box);
        root.append(&local_box);

        let (sender, receiver) = mpsc::channel::<UiMessage>();
        let connected = Rc::new(Cell::new(false));

        attach_ui_poller(
            receiver,
            CodexCardWidgets {
                title_label: title_label.clone(),
                account_label: account_label.clone(),
                status_label: status_label.clone(),
                limits_box: limits_box.clone(),
                local_box: local_box.clone(),
                login_button: login_button.clone(),
                refresh_button: refresh_button.clone(),
                connected: connected.clone(),
            },
        );

        start_worker(WorkerAction::Refresh, sender.clone());

        login_button.connect_clicked({
            let sender = sender.clone();
            let connected = connected.clone();
            move |_| {
                let action = if connected.get() {
                    WorkerAction::Logout
                } else {
                    WorkerAction::Login
                };

                start_worker(action, sender.clone())
            }
        });

        refresh_button
            .connect_clicked(move |_| start_worker(WorkerAction::Refresh, sender.clone()));

        Self { root }
    }

    pub fn widget(&self) -> &gtk::Box {
        &self.root
    }
}

impl Default for CodexCard {
    fn default() -> Self {
        Self::new()
    }
}

fn attach_ui_poller(receiver: mpsc::Receiver<UiMessage>, widgets: CodexCardWidgets) {
    glib::timeout_add_local(Duration::from_millis(100), move || {
        while let Ok(message) = receiver.try_recv() {
            match message {
                UiMessage::Browser(url) => {
                    if let Err(err) =
                        gio::AppInfo::launch_default_for_uri(&url, None::<&gio::AppLaunchContext>)
                    {
                        show_error(
                            &widgets.title_label,
                            &widgets.account_label,
                            &widgets.status_label,
                            &widgets.limits_box,
                            &widgets.local_box,
                            "Could not open browser",
                            &err.to_string(),
                        );
                    }
                }
                UiMessage::Status(status) => {
                    widgets.status_label.set_label(&status);
                    widgets.account_label.set_label("Waiting for Codex");
                    widgets.login_button.set_sensitive(false);
                    widgets.refresh_button.set_sensitive(false);
                }
                UiMessage::Usage(payload) => {
                    set_login_connected(&widgets, payload.limits.connected);
                    render_dashboard(
                        &payload.limits,
                        payload.local.as_ref(),
                        &widgets.title_label,
                        &widgets.account_label,
                        &widgets.status_label,
                        &widgets.limits_box,
                        &widgets.local_box,
                    );
                    widgets.login_button.set_sensitive(true);
                    widgets.refresh_button.set_sensitive(true);
                }
                UiMessage::Disconnected(detail) => {
                    set_login_connected(&widgets, false);
                    show_disconnected(
                        &widgets.title_label,
                        &widgets.account_label,
                        &widgets.status_label,
                        &widgets.limits_box,
                        &widgets.local_box,
                        &detail,
                    );
                    widgets.login_button.set_sensitive(true);
                    widgets.refresh_button.set_sensitive(true);
                }
                UiMessage::Error(error) => {
                    show_error(
                        &widgets.title_label,
                        &widgets.account_label,
                        &widgets.status_label,
                        &widgets.limits_box,
                        &widgets.local_box,
                        "Codex limit unavailable",
                        &error,
                    );
                    widgets.login_button.set_sensitive(true);
                    widgets.refresh_button.set_sensitive(true);
                }
            }
        }

        glib::ControlFlow::Continue
    });
}

fn start_worker(action: WorkerAction, sender: mpsc::Sender<UiMessage>) {
    let _ = sender.send(UiMessage::Status(match action {
        WorkerAction::Login => "Starting Codex login".to_string(),
        WorkerAction::Logout => "Logging out of Codex".to_string(),
        WorkerAction::Refresh => "Fetching Codex limit".to_string(),
    }));

    std::thread::spawn(move || {
        if let WorkerAction::Logout = action {
            match logout_codex() {
                Ok(()) => {
                    let _ = sender.send(UiMessage::Disconnected("Codex is logged out".to_string()));
                }
                Err(err) => {
                    let _ = sender.send(UiMessage::Error(error_message(err)));
                }
            }

            return;
        }

        let result = match action {
            WorkerAction::Login => login_and_fetch_usage(|event| match event {
                CodexClientEvent::OpenBrowser(url) => {
                    let _ = sender.send(UiMessage::Browser(url));
                }
                CodexClientEvent::Status(status) => {
                    let _ = sender.send(UiMessage::Status(status));
                }
            }),
            WorkerAction::Refresh => fetch_saved_usage(),
            WorkerAction::Logout => unreachable!("logout handled before usage fetch"),
        };

        match result {
            Ok(snapshot) => {
                let local = read_codex_local_usage().ok();
                let _ = sender.send(UiMessage::Usage(Box::new(DashboardPayload {
                    limits: format_snapshot_for_card(&snapshot),
                    local,
                })));
            }
            Err(CodexClientError::ReconnectRequired(message)) => {
                let _ = sender.send(UiMessage::Disconnected(message));
            }
            Err(err) => {
                let _ = sender.send(UiMessage::Error(error_message(err)));
            }
        }
    });
}

fn set_login_connected(widgets: &CodexCardWidgets, connected: bool) {
    widgets.connected.set(connected);
    widgets
        .login_button
        .set_label(if connected { "Logout" } else { "Login" });
}

fn render_dashboard(
    limits: &CodexCardDisplay,
    local: Option<&CodexLocalUsage>,
    title_label: &gtk::Label,
    account_label: &gtk::Label,
    status_label: &gtk::Label,
    limits_box: &gtk::Box,
    local_box: &gtk::Box,
) {
    title_label.set_label(&limits.title);
    account_label.set_label(limits.account.as_deref().unwrap_or("Connected"));
    status_label.set_label(&limits.status);

    clear_box(limits_box);
    clear_box(local_box);

    if let Some(session) = &limits.session {
        limits_box.append(&build_limit_row(session, "codex-session"));
    }

    if let Some(weekly) = &limits.weekly {
        limits_box.append(&build_limit_row(weekly, "codex-weekly"));
    }

    if let Some(local) = local {
        local_box.append(&build_daily_section(local));
        local_box.append(&build_token_summary(local));
    } else {
        let empty = gtk::Label::builder()
            .label("Daily usage appears when ccusage data is available")
            .halign(gtk::Align::Start)
            .wrap(true)
            .css_classes(["dim-label"])
            .build();
        local_box.append(&empty);
    }
}

fn show_disconnected(
    title_label: &gtk::Label,
    account_label: &gtk::Label,
    status_label: &gtk::Label,
    limits_box: &gtk::Box,
    local_box: &gtk::Box,
    detail: &str,
) {
    title_label.set_label("Codex");
    account_label.set_label("Not connected");
    status_label.set_label(detail);
    clear_box(limits_box);
    clear_box(local_box);
}

fn show_error(
    title_label: &gtk::Label,
    account_label: &gtk::Label,
    status_label: &gtk::Label,
    limits_box: &gtk::Box,
    local_box: &gtk::Box,
    title: &str,
    detail: &str,
) {
    title_label.set_label("Codex");
    account_label.set_label(title);
    status_label.set_label(detail);
    clear_box(limits_box);
    clear_box(local_box);
}

fn build_limit_row(limit: &CodexLimitDisplay, css_class: &str) -> gtk::Box {
    let row = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(6)
        .css_classes(["codex-limit-panel"])
        .build();

    let header = gtk::Box::builder()
        .orientation(gtk::Orientation::Horizontal)
        .spacing(8)
        .build();

    let name = gtk::Label::builder()
        .label(&limit.name)
        .halign(gtk::Align::Start)
        .hexpand(true)
        .css_classes(["heading"])
        .build();

    let remaining = gtk::Label::builder()
        .label(&limit.remaining_label)
        .halign(gtk::Align::End)
        .css_classes(["codex-metric"])
        .build();

    let used = gtk::Label::builder()
        .label(&limit.used_label)
        .halign(gtk::Align::End)
        .css_classes(["dim-label"])
        .build();

    header.append(&name);
    header.append(&remaining);
    header.append(&used);

    let progress = gtk::ProgressBar::builder()
        .height_request(8)
        .hexpand(true)
        .build();
    progress.add_css_class(css_class);
    progress.set_fraction(f64::from(limit.used_percent) / 100.0);

    let reset = gtk::Label::builder()
        .label(&limit.reset_label)
        .halign(gtk::Align::Start)
        .css_classes(["dim-label"])
        .build();

    row.append(&header);
    row.append(&progress);
    row.append(&reset);

    row
}

fn build_daily_section(local: &CodexLocalUsage) -> gtk::Box {
    let section = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(8)
        .css_classes(["codex-limit-panel"])
        .build();

    let title = gtk::Label::builder()
        .label("Daily Usage")
        .halign(gtk::Align::Start)
        .css_classes(["heading"])
        .build();

    let chart = gtk::Box::builder()
        .orientation(gtk::Orientation::Horizontal)
        .spacing(6)
        .height_request(92)
        .build();

    let max_tokens = local.days.iter().map(|day| day.tokens).max().unwrap_or(0);

    for day in &local.days {
        chart.append(&build_daily_bar(day, max_tokens));
    }

    section.append(&title);
    section.append(&chart);

    section
}

fn build_daily_bar(day: &CodexDailyUsage, max_tokens: u64) -> gtk::Box {
    let column = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(4)
        .hexpand(true)
        .valign(gtk::Align::End)
        .build();

    let max_height = 54_i32;
    let bar_height = if max_tokens == 0 || day.tokens == 0 {
        4
    } else {
        ((day.tokens as f64 / max_tokens as f64) * f64::from(max_height)).round() as i32
    }
    .clamp(4, max_height);
    let spacer_height = max_height - bar_height;

    let spacer = gtk::Box::builder()
        .height_request(spacer_height)
        .vexpand(false)
        .build();
    let bar = gtk::Box::builder()
        .height_request(bar_height)
        .hexpand(true)
        .css_classes(if day.tokens == 0 {
            ["codex-chart-bar-muted"]
        } else {
            ["codex-chart-bar"]
        })
        .build();

    let label = gtk::Label::builder()
        .label(short_period_label(&day.period))
        .halign(gtk::Align::Center)
        .css_classes(["dim-label"])
        .build();

    column.append(&spacer);
    column.append(&bar);
    column.append(&label);

    column
}

fn build_token_summary(local: &CodexLocalUsage) -> gtk::Box {
    let section = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(8)
        .css_classes(["codex-limit-panel"])
        .build();

    let title = gtk::Label::builder()
        .label("Token Usage")
        .halign(gtk::Align::Start)
        .css_classes(["heading"])
        .build();

    let values = gtk::Box::builder()
        .orientation(gtk::Orientation::Horizontal)
        .spacing(12)
        .build();

    let tokens = gtk::Label::builder()
        .label(format!("Today {}", format_tokens(local.tokens_today)))
        .halign(gtk::Align::Start)
        .hexpand(true)
        .build();

    let cost = gtk::Label::builder()
        .label(format!("Cost ${:.2}", local.cost_today))
        .halign(gtk::Align::End)
        .css_classes(["dim-label"])
        .build();

    values.append(&tokens);
    values.append(&cost);

    section.append(&title);
    section.append(&values);

    if !local.model_history.is_empty() {
        section.append(&build_model_history_section(local));
    }

    section
}

fn build_model_history_section(local: &CodexLocalUsage) -> gtk::Box {
    let list = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(7)
        .build();

    let title = gtk::Label::builder()
        .label("Model History")
        .halign(gtk::Align::Start)
        .css_classes(["dim-label"])
        .build();
    list.append(&title);

    for model in &local.model_history {
        list.append(&build_model_history_row(model));
    }

    list
}

fn build_model_history_row(model: &CodexModelUsage) -> gtk::Box {
    let row = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(4)
        .build();

    let header = gtk::Box::builder()
        .orientation(gtk::Orientation::Horizontal)
        .spacing(8)
        .build();

    let name = gtk::Label::builder()
        .label(&model.model_name)
        .halign(gtk::Align::Start)
        .hexpand(true)
        .ellipsize(gtk::pango::EllipsizeMode::End)
        .build();

    let detail = gtk::Label::builder()
        .label(format!(
            "{}% / {} / {}d",
            model.usage_percent,
            format_tokens(model.tokens),
            model.days_used
        ))
        .halign(gtk::Align::End)
        .css_classes(["dim-label"])
        .build();

    header.append(&name);
    header.append(&detail);

    let progress = gtk::ProgressBar::builder()
        .height_request(5)
        .hexpand(true)
        .build();
    progress.add_css_class("codex-model-progress");
    progress.set_fraction(f64::from(model.usage_percent) / 100.0);

    row.append(&header);
    row.append(&progress);

    row
}

fn clear_box(container: &gtk::Box) {
    while let Some(child) = container.first_child() {
        container.remove(&child);
    }
}

fn short_period_label(period: &str) -> &str {
    period.get(5..).unwrap_or(period)
}

fn install_codex_css() {
    let Some(display) = gtk::gdk::Display::default() else {
        return;
    };

    let provider = gtk::CssProvider::new();
    provider.load_from_data(
        "
        .codex-limit-panel {
            padding: 0;
            border-radius: 0;
            background: transparent;
        }
        .codex-metric {
            color: #ffb340;
            font-weight: 700;
        }
        progressbar.codex-session > trough > progress {
            background: #ff9f0a;
            border-radius: 999px;
        }
        progressbar.codex-weekly > trough > progress {
            background: #30d158;
            border-radius: 999px;
        }
        progressbar.codex-model-progress > trough > progress {
            background: #0a84ff;
            border-radius: 999px;
        }
        progressbar > trough {
            min-height: 8px;
            border-radius: 999px;
        }
        .codex-chart-bar {
            background: #ff453a;
            border-radius: 5px;
        }
        .codex-chart-bar-muted {
            background: #ffd60a;
            border-radius: 5px;
        }
        ",
    );
    gtk::style_context_add_provider_for_display(
        &display,
        &provider,
        gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
}

fn error_message(err: CodexClientError) -> String {
    match err {
        CodexClientError::Storage(message) => {
            format!("{message}. Secure keyring storage is required.")
        }
        CodexClientError::Network(message)
        | CodexClientError::OAuth(message)
        | CodexClientError::Parse(message)
        | CodexClientError::Callback(message)
        | CodexClientError::Unauthorized(message)
        | CodexClientError::ReconnectRequired(message) => message,
    }
}
