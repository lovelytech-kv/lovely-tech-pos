//! mDNS service discovery for Lovely Tech POS LAN server discovery.

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use tauri::command;

const SERVICE_TYPE: &str = "_lovely-tech-pos._tcp.local.";
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredServer {
    pub service_name: String,
    pub hostname: String,
    pub addresses: Vec<String>,
    pub port: u16,
    pub txt_records: HashMap<String, String>,
}

/// Blocking mDNS browse for `timeout`. Kept separate from the Tauri command
/// so the layered UDP/subnet discovery can run it with the remaining budget.
pub fn discover_mdns_servers(timeout: Duration) -> Result<Vec<DiscoveredServer>, String> {
    let daemon = ServiceDaemon::new().map_err(|e| format!("Failed to create mDNS daemon: {}", e))?;

    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|e| format!("Failed to browse services: {}", e))?;

    let mut discovered = Vec::new();
    let start = std::time::Instant::now();

    while start.elapsed() < timeout {
        let remaining = timeout.saturating_sub(start.elapsed());
        let wait = remaining.min(Duration::from_millis(500));
        if wait.is_zero() {
            break;
        }
        match receiver.recv_timeout(wait) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                if let Some(server) = parse_service_info(info) {
                    discovered.push(server);
                }
            }
            Ok(ServiceEvent::ServiceFound(_, _)) => {
                // Service found but not yet resolved; wait for resolution
            }
            Ok(ServiceEvent::ServiceRemoved(_, _)) => {
                // Service removed; ignore
            }
            Ok(_) => {
                // Other events (SearchStarted/SearchStopped/ServiceData); ignore
            }
            Err(flume::RecvTimeoutError::Timeout) => {
                // Continue waiting until the overall timeout
            }
            Err(flume::RecvTimeoutError::Disconnected) => {
                break;
            }
        }
    }

    let _ = daemon.shutdown();

    Ok(discovered)
}

#[command]
pub async fn discover_lovely_pos_servers() -> Result<Vec<DiscoveredServer>, String> {
    discover_mdns_servers(DISCOVERY_TIMEOUT)
}

fn parse_service_info(info: ServiceInfo) -> Option<DiscoveredServer> {
    let hostname = info.get_hostname().to_string();
    let port = info.get_port();
    let addresses: Vec<String> = info
        .get_addresses()
        .iter()
        .map(|addr| addr.to_string())
        .collect();

    let mut txt_records = HashMap::new();
    for prop in info.get_properties().iter() {
        if let Some(val) = prop.val() {
            if let Ok(val_str) = std::str::from_utf8(val) {
                txt_records.insert(prop.key().to_string(), val_str.to_string());
            }
        }
    }

    // Only include services that have the required identity fields
    if txt_records.contains_key("product") && txt_records.contains_key("instance_id") {
        Some(DiscoveredServer {
            service_name: info.get_fullname().to_string(),
            hostname,
            addresses,
            port,
            txt_records,
        })
    } else {
        None
    }
}
