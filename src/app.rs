use adw::prelude::*;
use gtk::Application;

use crate::window::build_main_window;

const APP_ID: &str = "com.fabianperkasa.Utamie";

pub fn run() {
    let app = Application::builder().application_id(APP_ID).build();

    app.connect_activate(|app| {
        adw::init().expect("Failed to initialize libadwaita");
        build_main_window(app);
    });

    app.run();
}
