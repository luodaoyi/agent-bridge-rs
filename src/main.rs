mod app;
mod gui_fonts;
mod hooks;
mod install;
mod protocol;
mod server;
mod session;
mod terminal_gui;
mod transport;
mod tui;
mod version_check;
mod worker;

fn main() {
    let mut internal_args = std::env::args_os().skip(1);
    if internal_args.next().as_deref() == Some(std::ffi::OsStr::new("__agy-headless")) {
        if let Err(error) = session::run_agy_headless(internal_args) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    app::main();
}
