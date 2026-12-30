use adw::prelude::*;
use gtk::Application;

use crate::widgets::codex_card::CodexCard;
use crate::widgets::usage_card::UsageCard;

pub fn build_main_window(app: &Application) {
    let window = adw::ApplicationWindow::builder()
        .application(app)
        .title("Utamie")
        .default_width(460)
        .default_height(620)
        .build();

    let header = adw::HeaderBar::new();

    let title = gtk::Label::builder()
        .label("Utamie")
        .css_classes(["title-1"])
        .halign(gtk::Align::Start)
        .build();

    let subtitle = gtk::Label::builder()
        .label("AI coding session watcher")
        .css_classes(["dim-label"])
        .halign(gtk::Align::Start)
        .build();

    let hero = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(6)
        .margin_top(24)
        .margin_bottom(12)
        .margin_start(20)
        .margin_end(20)
        .build();

    hero.append(&title);
    hero.append(&subtitle);

    let content = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(14)
        .margin_top(12)
        .margin_bottom(20)
        .margin_start(20)
        .margin_end(20)
        .build();

    content.append(&hero);

    let codex_card = CodexCard::new();
    content.append(codex_card.widget());

    let usages = crate::usage::without_codex_usage(crate::usage::get_usage());

    for usage in usages {
        let card = UsageCard::new(&usage.name, &usage.usage_text(), &usage.detail_text());

        content.append(card.widget());
    }

    let toolbar_view = adw::ToolbarView::new();
    toolbar_view.add_top_bar(&header);
    toolbar_view.set_content(Some(&content));

    window.set_content(Some(&toolbar_view));
    window.present();
}
