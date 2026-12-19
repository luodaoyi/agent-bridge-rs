use std::{fs::File, io::Write, path::Path};

use anyhow::{Context, Result, bail};
use serde::Serialize;

use crate::{
    protocol::{MAX_READ_LIMIT, Request, ResponseEnvelope, ResponseResult, TurnOutputExportResult},
    transport,
};

const PREVIEW_MAX_CHARS: usize = 200;

pub(super) struct OutputCommandOptions {
    pub(super) session: String,
    pub(super) turn: Option<u32>,
    pub(super) offset: Option<u64>,
    pub(super) limit: Option<u32>,
    pub(super) out_path: Option<String>,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum OutputCommandResponse {
    Rpc(ResponseEnvelope),
    Export {
        id: String,
        ok: bool,
        result: ExportEnvelopeResult,
    },
}

#[derive(Serialize)]
pub(super) struct ExportEnvelopeResult {
    #[serde(rename = "type")]
    pub(super) kind: &'static str,
    pub(super) value: TurnOutputExportResult,
}

impl OutputCommandResponse {
    pub(super) fn is_ok(&self) -> bool {
        match self {
            Self::Rpc(response) => response.ok,
            Self::Export { ok, .. } => *ok,
        }
    }
}

pub(super) fn execute_output(options: OutputCommandOptions) -> Result<OutputCommandResponse> {
    execute_output_with(options, |request| transport::call(request, true))
}

pub(super) fn execute_output_with<F>(
    options: OutputCommandOptions,
    mut call_rpc: F,
) -> Result<OutputCommandResponse>
where
    F: FnMut(Request) -> Result<ResponseEnvelope>,
{
    let Some(out_path) = options.out_path else {
        return Ok(OutputCommandResponse::Rpc(call_rpc(Request::Output {
            session: options.session,
            turn: options.turn,
            offset: options.offset,
            limit: options.limit,
        })?));
    };

    let mut offset = 0_u64;
    let mut resolved_turn = options.turn;
    let mut available_turns = Vec::new();
    let mut source = String::new();
    let mut total_bytes = 0_u64;
    let mut full_text = String::new();

    loop {
        let response = call_rpc(Request::Output {
            session: options.session.clone(),
            turn: resolved_turn,
            offset: Some(offset),
            limit: Some(MAX_READ_LIMIT),
        })?;
        if !response.ok {
            return Ok(OutputCommandResponse::Rpc(response));
        }
        let Some(ResponseResult::TurnOutput(page)) = response.result else {
            bail!("runtime returned an unexpected output response");
        };
        if page.session != options.session
            || resolved_turn.is_some_and(|turn| turn != page.turn)
            || page.offset != offset
        {
            bail!("runtime output page does not match the requested session, turn or offset");
        }
        if offset == 0 {
            resolved_turn = Some(page.turn);
            source = page.source;
            available_turns = page.available_turns;
            total_bytes = page.total_bytes;
        } else if page.source != source || page.total_bytes != total_bytes {
            bail!("runtime output changed during report export");
        }
        if page.text.is_empty() && !page.eof {
            bail!("runtime output page made no forward progress before eof");
        }
        full_text.push_str(&page.text);
        offset = page.next_offset;
        if page.eof {
            let export_path = Path::new(&out_path);
            let mut file = File::create(export_path).with_context(|| {
                format!(
                    "failed to create output export file {}",
                    export_path.display()
                )
            })?;
            file.write_all(full_text.as_bytes()).with_context(|| {
                format!(
                    "failed to write output export file {}",
                    export_path.display()
                )
            })?;
            file.flush().with_context(|| {
                format!(
                    "failed to flush output export file {}",
                    export_path.display()
                )
            })?;
            let (head_preview, tail_preview) = build_previews(&full_text, PREVIEW_MAX_CHARS);
            return Ok(OutputCommandResponse::Export {
                id: response.id,
                ok: true,
                result: ExportEnvelopeResult {
                    kind: "turn_output_export",
                    value: TurnOutputExportResult {
                        session: options.session,
                        turn: resolved_turn.unwrap_or(page.turn),
                        available_turns,
                        source,
                        path: out_path,
                        total_bytes,
                        truncated: false,
                        head_preview,
                        tail_preview,
                    },
                },
            });
        }
    }
}

fn build_previews(text: &str, max_chars: usize) -> (String, String) {
    let char_count = text.chars().count();
    if char_count <= max_chars {
        return (text.to_owned(), text.to_owned());
    }
    let head: String = text.chars().take(max_chars).collect();
    let tail: String = text.chars().skip(char_count - max_chars).collect();
    (head, tail)
}
