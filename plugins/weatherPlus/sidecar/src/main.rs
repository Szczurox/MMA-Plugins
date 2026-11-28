//! Weather+ bulk sidecar. Reads cloud cover from NASA POWER's satellite-based store, with ERA5
//! from Google's public ARCO-ERA5 store as the backup. Both are read with HTTP range requests,
//! so no chunk file is ever downloaded whole.
//!
//! Command:
//!   lookup  --input rows.json   one JSON line per row:
//!                               {"id":..,"cloudCover":..,"source":..} or {"id":..,"error":..}

// The cache is shared by every sidecar and lives in scaffold/; see its header.
#[path = "../../../../scaffold/sidecar/cache.rs"]
mod cache;
mod blosc;
mod era5;
mod http;
mod lookup;
mod model;
mod power;
mod time;

use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(name = "mma-weather-plus")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Cloud cover (%) for [{id, lat, lng, t}] rows; `t` is unix seconds, floored to the UTC hour.
    Lookup {
        /// JSON file with the rows; read from stdin when absent.
        #[arg(long)]
        input: Option<String>,
        #[arg(long, default_value_t = 128)]
        threads: usize,
        /// The host passes these to every sidecar; `data_dir` is where downloads are cached.
        #[arg(long, hide = true)]
        model_dir: Option<String>,
        #[arg(long, hide = true)]
        data_dir: Option<String>,
        /// Anything else the host adds is ignored.
        #[arg(trailing_var_arg = true, allow_hyphen_values = true, hide = true)]
        rest: Vec<String>,
    },
}

fn main() {
    // Report how the host launched us (stderr reaches the host's sidecar log).
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) => {
            eprintln!("bad arguments {:?}: {e}", std::env::args().collect::<Vec<_>>());
            e.exit();
        }
    };
    match cli.command {
        Command::Lookup { input, threads, data_dir, .. } => lookup::run(input.as_deref(), threads, data_dir.as_deref()),
    }
}
