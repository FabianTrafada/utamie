use adw::prelude::*;

pub struct UsageCard {
    root: gtk::Box,
}

impl UsageCard {
    pub fn new(title: &str, usage: &str, detail: &str) -> Self {
        let root = gtk::Box::builder()
            .orientation(gtk::Orientation::Vertical)
            .spacing(8)
            .margin_top(8)
            .margin_bottom(8)
            .margin_start(8)
            .margin_end(8)
            .css_classes(["card"])
            .build();

        let title_label = gtk::Label::builder()
            .label(title)
            .halign(gtk::Align::Start)
            .css_classes(["heading"])
            .build();

        let usage_label = gtk::Label::builder()
            .label(usage)
            .halign(gtk::Align::Start)
            .build();

        let detail_label = gtk::Label::builder()
            .label(detail)
            .halign(gtk::Align::Start)
            .css_classes(["dim-label"])
            .build();

        root.append(&title_label);
        root.append(&usage_label);
        root.append(&detail_label);

        Self { root }
    }

    pub fn widget(&self) -> &gtk::Box {
        &self.root
    }
}
