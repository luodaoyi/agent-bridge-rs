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
    let worker = internal_args.next().and_then(|arg| match arg.to_str()? {
        "__agy-headless" => Some(protocol::WorkerKind::Agy),
        "__opencode-headless" => Some(protocol::WorkerKind::OpenCode),
        "__gemini-headless" => Some(protocol::WorkerKind::Gemini),
        "__cursor-agent-headless" => Some(protocol::WorkerKind::CursorAgent),
        "__copilot-headless" => Some(protocol::WorkerKind::Copilot),
        _ => None,
    });
    if let Some(worker) = worker {
        if let Err(error) = session::run_headless(worker, internal_args) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    app::main();
}
