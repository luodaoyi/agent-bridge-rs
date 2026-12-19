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
    let internal = internal_args.next();
    let worker = match internal.as_deref().and_then(std::ffi::OsStr::to_str) {
        Some("__agy-headless") => Some(protocol::WorkerKind::Agy),
        Some("__gemini-headless") => Some(protocol::WorkerKind::Gemini),
        _ => None,
    };
    if let Some(worker) = worker {
        if let Err(error) = session::run_headless(worker, internal_args) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    app::main();
}
