//! Chunk 4.5 — layered LAN discovery (UDP responder + subnet sweep + mDNS).
//!
//! The client no longer depends on mDNS alone:
//!   Layer 2: UDP probe to limited broadcast + each interface's directed
//!            broadcast; replies are answered by the backend UDP responder.
//!   Layer 3: bounded-concurrency HTTP GET /discovery/info sweep of the local
//!            IPv4 /24.
//!   Layer 4: existing mDNS browse, run concurrently and never allowed to block
//!            the overall timeout.
//!
//! Results are deduplicated by shop_uuid + instance_id with UDP preferred over
//! subnet, and subnet preferred over mDNS. The datagram/HTTP source address is
//! always trusted, never a host claimed inside the payload.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use tauri::command;

pub const UDP_DISCOVERY_PORT: u16 = 47891;
pub const HTTP_SERVER_PORT: u16 = 8000;
const UDP_PROBE: &str = r#"{"type":"ltpos_discover","protocol_version":1}"#;
const UDP_PHASE_MAX_MS: u64 = 1_500;
const SUBNET_PHASE_MAX_MS: u64 = 3_500;
const MDNS_PHASE_MAX_MS: u64 = 1_500;
const SUBNET_CONNECT_TIMEOUT_MS: u64 = 350;
const SUBNET_WORKERS: usize = 32;
const MAX_HTTP_BODY_BYTES: usize = 8192;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DiscoveredServer {
    pub host: String,
    pub port: u16,
    pub shop_uuid: Option<String>,
    pub instance_id: String,
    pub app_version: String,
    pub api_version: String,
    pub source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetInterface {
    pub ip: Ipv4Addr,
    pub netmask: Ipv4Addr,
}

/// Tauri command: non-blocking async wrapper around the blocking discovery.
#[command]
pub async fn discover_lan_servers(timeout_ms: u64) -> Vec<DiscoveredServer> {
    tauri::async_runtime::spawn_blocking(move || discover_lan_servers_blocking(timeout_ms))
        .await
        .unwrap_or_default()
}

/// Pure-ish blocking entry point used by the command and timeout tests.
pub fn discover_lan_servers_blocking(timeout_ms: u64) -> Vec<DiscoveredServer> {
    if timeout_ms == 0 {
        return Vec::new();
    }
    let budget = Duration::from_millis(timeout_ms.min(30_000));
    let deadline = Instant::now() + budget;

    let interfaces = local_interfaces();
    let (tx, rx) = mpsc::channel::<(u8, Vec<DiscoveredServer>)>();

    // Layer 2 — UDP probe/response.
    {
        let tx = tx.clone();
        let udp_interfaces = interfaces.clone();
        let udp_deadline = Instant::now() + budget.min(Duration::from_millis(UDP_PHASE_MAX_MS));
        std::thread::spawn(move || {
            let results = udp_discover(&udp_interfaces, udp_deadline);
            let _ = tx.send((0, results));
        });
    }

    // Layer 3 — bounded /24 HTTP sweep.
    {
        let tx = tx.clone();
        let subnet_interfaces = interfaces;
        let subnet_deadline =
            Instant::now() + budget.min(Duration::from_millis(SUBNET_PHASE_MAX_MS));
        std::thread::spawn(move || {
            let results = subnet_discover(&subnet_interfaces, subnet_deadline);
            let _ = tx.send((1, results));
        });
    }

    // Layer 4 — existing mDNS browse, bounded by the same overall budget.
    {
        let tx = tx.clone();
        let mdns_budget = budget.min(Duration::from_millis(MDNS_PHASE_MAX_MS));
        std::thread::spawn(move || {
            let results = match crate::mdns_discovery::discover_mdns_servers(mdns_budget) {
                Ok(servers) => servers
                    .iter()
                    .filter_map(mdns_to_discovered)
                    .collect::<Vec<_>>(),
                Err(_) => Vec::new(),
            };
            let _ = tx.send((2, results));
        });
    }
    drop(tx);

    let mut udp_results = Vec::new();
    let mut subnet_results = Vec::new();
    let mut mdns_results = Vec::new();
    let mut completed = 0usize;
    while completed < 3 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok((0, results)) => {
                udp_results = results;
                completed += 1;
            }
            Ok((1, results)) => {
                subnet_results = results;
                completed += 1;
            }
            Ok((2, results)) => {
                mdns_results = results;
                completed += 1;
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }

    merge_discovered(udp_results, subnet_results, mdns_results)
}

fn value_to_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn non_empty_string(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// Parse a UDP identity datagram. `source` is the actual datagram source
/// address and is always used as the host (a claimed host is never trusted).
pub fn parse_udp_response(bytes: &[u8], source: SocketAddr) -> Option<DiscoveredServer> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    if value.get("type").and_then(Value::as_str) != Some("ltpos_identity") {
        return None;
    }
    let product = non_empty_string(value.get("product"))?;
    if product.is_empty() {
        return None;
    }
    let instance_id = non_empty_string(value.get("instance_id"))?;
    let app_version = value_to_string(value.get("app_version"))?;
    let api_version = value_to_string(value.get("api_version"))?;
    let shop_uuid = non_empty_string(value.get("shop_uuid"));
    let port = value
        .get("port")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p > 0)
        .unwrap_or(HTTP_SERVER_PORT);

    Some(DiscoveredServer {
        host: source.ip().to_string(),
        port,
        shop_uuid,
        instance_id,
        app_version,
        api_version,
        source: "udp".to_string(),
    })
}

/// Parse an HTTP response from `GET /discovery/info`. `host` is the address we
/// actually connected to, never a value from the response body.
pub fn parse_http_discovery_response(
    raw: &[u8],
    host: Ipv4Addr,
    port: u16,
) -> Option<DiscoveredServer> {
    let text = String::from_utf8_lossy(raw);
    let mut parts = text.splitn(2, "\r\n\r\n");
    let head = parts.next()?;
    let body = parts.next()?.trim();
    let status_line = head.lines().next().unwrap_or("");
    let mut status_parts = status_line.split_whitespace();
    let _protocol = status_parts.next()?;
    let status = status_parts.next()?;
    if status != "200" {
        return None;
    }
    let value: Value = serde_json::from_str(body).ok()?;
    let product = non_empty_string(value.get("product"))?;
    if product.is_empty() {
        return None;
    }
    let instance_id = non_empty_string(value.get("instance_id"))?;
    let app_version = value_to_string(value.get("app_version"))?;
    let api_version = value_to_string(value.get("api_version"))?;
    let shop_uuid = non_empty_string(value.get("shop_uuid"));

    Some(DiscoveredServer {
        host: host.to_string(),
        port,
        shop_uuid,
        instance_id,
        app_version,
        api_version,
        source: "subnet".to_string(),
    })
}

fn mdns_to_discovered(server: &crate::mdns_discovery::DiscoveredServer) -> Option<DiscoveredServer> {
    let host = server
        .addresses
        .iter()
        .find(|a| a.parse::<Ipv4Addr>().is_ok())
        .or_else(|| server.addresses.first())?
        .clone();
    let txt = &server.txt_records;
    let instance_id = txt
        .get("instance_id")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())?
        .to_string();
    let shop_uuid = txt
        .get("shop_uuid")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let app_version = txt.get("app_version").cloned().unwrap_or_default();
    let api_version = txt.get("api_version").cloned().unwrap_or_default();

    Some(DiscoveredServer {
        host,
        port: server.port,
        shop_uuid,
        instance_id,
        app_version,
        api_version,
        source: "mdns".to_string(),
    })
}

fn source_priority(source: &str) -> u8 {
    match source {
        "udp" => 0,
        "subnet" => 1,
        _ => 2,
    }
}

/// Deduplicate by shop_uuid + instance_id and order UDP -> subnet -> mDNS.
pub fn merge_discovered(
    udp: Vec<DiscoveredServer>,
    subnet: Vec<DiscoveredServer>,
    mdns: Vec<DiscoveredServer>,
) -> Vec<DiscoveredServer> {
    let mut merged: Vec<DiscoveredServer> = Vec::new();
    for candidate in udp.into_iter().chain(subnet).chain(mdns) {
        let key = format!(
            "{}|{}",
            candidate.shop_uuid.as_deref().unwrap_or(""),
            candidate.instance_id
        );
        if let Some(existing) = merged.iter_mut().find(|item| {
            format!(
                "{}|{}",
                item.shop_uuid.as_deref().unwrap_or(""),
                item.instance_id
            ) == key
        }) {
            if source_priority(&candidate.source) < source_priority(&existing.source) {
                *existing = candidate;
            }
            continue;
        }
        merged.push(candidate);
    }
    merged.sort_by(|a, b| {
        source_priority(&a.source)
            .cmp(&source_priority(&b.source))
            .then_with(|| a.host.cmp(&b.host))
            .then_with(|| a.port.cmp(&b.port))
    });
    merged
}

pub fn directed_broadcast(iface: &NetInterface) -> Option<Ipv4Addr> {
    if iface.ip.is_loopback() || iface.ip.is_unspecified() {
        return None;
    }
    let ip = u32::from(iface.ip);
    let mask = u32::from(iface.netmask);
    if mask == 0 || mask == u32::MAX {
        return None;
    }
    let broadcast = (ip & mask) | !mask;
    let address = Ipv4Addr::from(broadcast);
    if address.is_broadcast() {
        return None;
    }
    Some(address)
}

/// Build the directed broadcast address for every non-loopback IPv4 interface.
pub fn directed_broadcasts(interfaces: &[NetInterface]) -> Vec<Ipv4Addr> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for iface in interfaces {
        if let Some(address) = directed_broadcast(iface) {
            if seen.insert(address) {
                out.push(address);
            }
        }
    }
    out
}

/// All host addresses in the local IPv4 /24, excluding network, broadcast and
/// the local machine itself.
pub fn subnet_hosts(local_ip: Ipv4Addr) -> Vec<Ipv4Addr> {
    let [a, b, c, _] = local_ip.octets();
    let mut hosts = Vec::with_capacity(253);
    for last in 1..=254u8 {
        let ip = Ipv4Addr::new(a, b, c, last);
        if ip != local_ip {
            hosts.push(ip);
        }
    }
    hosts
}

fn choose_local_ipv4(interfaces: &[NetInterface]) -> Option<Ipv4Addr> {
    interfaces
        .iter()
        .map(|iface| iface.ip)
        .find(|ip| !ip.is_loopback() && is_private_ipv4(*ip))
        .or_else(|| {
            interfaces
                .iter()
                .map(|iface| iface.ip)
                .find(|ip| !ip.is_loopback() && !ip.is_unspecified())
        })
}

fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 10
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 168)
}

fn fallback_primary_interface() -> Vec<NetInterface> {
    let socket = match UdpSocket::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0))) {
        Ok(socket) => socket,
        Err(_) => return Vec::new(),
    };
    if socket
        .connect(SocketAddr::from((Ipv4Addr::new(8, 8, 8, 8), 80)))
        .is_err()
    {
        return Vec::new();
    }
    match socket.local_addr().ok().map(|addr| addr.ip()) {
        Some(IpAddr::V4(ip)) if !ip.is_loopback() && !ip.is_unspecified() => {
            vec![NetInterface {
                ip,
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            }]
        }
        _ => Vec::new(),
    }
}

#[cfg(windows)]
mod platform_interfaces {
    use super::NetInterface;
    use std::net::Ipv4Addr;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MibIpAddrRow {
        dw_addr: u32,
        dw_index: u32,
        dw_mask: u32,
        dw_bcast_addr: u32,
        dw_reasm_size: u32,
        _unused1: u16,
        _w_type: u16,
    }

    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetIpAddrTable(table: *mut u8, size: *mut u32, order: i32) -> u32;
    }

    pub fn get() -> Vec<NetInterface> {
        const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
        let mut size: u32 = 0;
        let first = unsafe { GetIpAddrTable(std::ptr::null_mut(), &mut size, 0) };
        if first != ERROR_INSUFFICIENT_BUFFER && first != 0 {
            return Vec::new();
        }
        if size < 4 {
            return Vec::new();
        }
        for _ in 0..3 {
            let mut buffer = vec![0u8; size as usize];
            let result = unsafe { GetIpAddrTable(buffer.as_mut_ptr(), &mut size, 0) };
            if result == ERROR_INSUFFICIENT_BUFFER {
                continue;
            }
            if result != 0 {
                return Vec::new();
            }
            let count = u32::from_ne_bytes([
                buffer[0], buffer[1], buffer[2], buffer[3],
            ]) as usize;
            let row_size = std::mem::size_of::<MibIpAddrRow>();
            let mut out = Vec::new();
            for index in 0..count {
                let offset = 4 + index * row_size;
                if offset + row_size > buffer.len() {
                    break;
                }
                let row = unsafe {
                    std::ptr::read_unaligned(buffer.as_ptr().add(offset) as *const MibIpAddrRow)
                };
                let ip = Ipv4Addr::from(u32::from_be(row.dw_addr));
                let netmask = Ipv4Addr::from(u32::from_be(row.dw_mask));
                if ip.is_loopback() || ip.is_unspecified() {
                    continue;
                }
                out.push(NetInterface { ip, netmask });
            }
            return out;
        }
        Vec::new()
    }
}

/// Enumerate non-loopback IPv4 interfaces. On Windows this uses the
/// dependency-free IP Helper API; other platforms fall back to the primary
/// interface with a /24 mask.
pub fn local_interfaces() -> Vec<NetInterface> {
    let interfaces = {
        #[cfg(windows)]
        {
            platform_interfaces::get()
        }
        #[cfg(not(windows))]
        {
            Vec::new()
        }
    };
    if interfaces.is_empty() {
        fallback_primary_interface()
    } else {
        interfaces
    }
}

/// Destinations for the UDP probe: limited broadcast plus every per-interface
/// directed broadcast (deduplicated), using `directed_broadcasts` as the single
/// source of truth.
fn probe_destinations(interfaces: &[NetInterface]) -> Vec<Ipv4Addr> {
    let mut destinations = vec![Ipv4Addr::BROADCAST];
    destinations.extend(directed_broadcasts(interfaces));
    destinations
}

fn build_probe_sockets(interfaces: &[NetInterface], port: u16) -> Vec<UdpSocket> {
    let mut sockets = Vec::new();
    let probe = UDP_PROBE.as_bytes();

    for destination in probe_destinations(interfaces) {
        // Limited broadcast uses a wildcard socket. On Windows that may leave
        // via a single interface, which is why each directed broadcast is sent
        // from a socket bound to its interface's address.
        let bind_ip = if destination.is_broadcast() {
            Ipv4Addr::UNSPECIFIED
        } else {
            interfaces
                .iter()
                .find(|iface| directed_broadcast(iface) == Some(destination))
                .map(|iface| iface.ip)
                .unwrap_or(Ipv4Addr::UNSPECIFIED)
        };
        let socket = UdpSocket::bind(SocketAddr::from((bind_ip, 0))).or_else(|_| {
            let socket = UdpSocket::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)))?;
            Ok::<UdpSocket, std::io::Error>(socket)
        });
        let Ok(socket) = socket else {
            continue;
        };
        let _ = socket.set_broadcast(true);
        if socket
            .send_to(probe, SocketAddr::from((destination, port)))
            .is_ok()
        {
            let _ = socket.set_nonblocking(true);
            sockets.push(socket);
        }
    }

    sockets
}

fn udp_discover(interfaces: &[NetInterface], deadline: Instant) -> Vec<DiscoveredServer> {
    let sockets = build_probe_sockets(interfaces, UDP_DISCOVERY_PORT);
    if sockets.is_empty() {
        return Vec::new();
    }
    let mut results = Vec::new();
    let mut buffer = [0u8; 2048];
    loop {
        for socket in &sockets {
            loop {
                match socket.recv_from(&mut buffer) {
                    Ok((len, source)) => {
                        if let Some(server) = parse_udp_response(&buffer[..len], source) {
                            results.push(server);
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => break,
                }
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    results
}

fn probe_subnet_host(ip: Ipv4Addr, timeout: Duration) -> Option<DiscoveredServer> {
    let address = SocketAddr::from((ip, HTTP_SERVER_PORT));
    let mut stream = TcpStream::connect_timeout(&address, timeout).ok()?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!(
        "GET /discovery/info HTTP/1.0\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        ip
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = Vec::with_capacity(1024);
    let mut chunk = [0u8; 512];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                raw.extend_from_slice(&chunk[..read]);
                if raw.len() >= MAX_HTTP_BODY_BYTES {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    parse_http_discovery_response(&raw, ip, HTTP_SERVER_PORT)
}

fn subnet_discover(interfaces: &[NetInterface], deadline: Instant) -> Vec<DiscoveredServer> {
    let Some(local_ip) = choose_local_ipv4(interfaces) else {
        return Vec::new();
    };
    let hosts = Arc::new(subnet_hosts(local_ip));
    if hosts.is_empty() {
        return Vec::new();
    }
    let next = Arc::new(AtomicUsize::new(0));
    let (tx, rx) = mpsc::channel::<DiscoveredServer>();
    let workers = SUBNET_WORKERS.min(hosts.len());

    std::thread::scope(|scope| {
        for _ in 0..workers {
            let hosts = Arc::clone(&hosts);
            let next = Arc::clone(&next);
            let tx = tx.clone();
            scope.spawn(move || loop {
                if Instant::now() >= deadline {
                    break;
                }
                let index = next.fetch_add(1, Ordering::Relaxed);
                if index >= hosts.len() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let timeout = remaining.min(Duration::from_millis(SUBNET_CONNECT_TIMEOUT_MS));
                if let Some(server) = probe_subnet_host(hosts[index], timeout) {
                    let _ = tx.send(server);
                }
            });
        }
    });

    let mut results = Vec::new();
    while let Ok(server) = rx.try_recv() {
        results.push(server);
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    fn udp_body(instance: &str, shop: &str) -> Vec<u8> {
        format!(
            r#"{{"type":"ltpos_identity","product":"Lovely Tech POS System","protocol_version":1,"api_version":"1","app_version":"1.0.0","instance_id":"{}","shop_uuid":"{}","port":8000}}"#,
            instance, shop
        )
        .into_bytes()
    }

    fn server(source: &str, host: &str, shop: &str, instance: &str) -> DiscoveredServer {
        DiscoveredServer {
            host: host.to_string(),
            port: 8000,
            shop_uuid: Some(shop.to_string()),
            instance_id: instance.to_string(),
            app_version: "1.0.0".to_string(),
            api_version: "1".to_string(),
            source: source.to_string(),
        }
    }

    #[test]
    fn parses_udp_identity_response() {
        let source: SocketAddr = "192.168.1.20:47891".parse().unwrap();
        let parsed = parse_udp_response(&udp_body("inst-1", "shop-1"), source).unwrap();
        assert_eq!(parsed.host, "192.168.1.20");
        assert_eq!(parsed.port, 8000);
        assert_eq!(parsed.shop_uuid.as_deref(), Some("shop-1"));
        assert_eq!(parsed.instance_id, "inst-1");
        assert_eq!(parsed.app_version, "1.0.0");
        assert_eq!(parsed.api_version, "1");
        assert_eq!(parsed.source, "udp");
    }

    #[test]
    fn udp_parser_uses_datagram_source_not_claimed_host() {
        let body = br#"{"type":"ltpos_identity","product":"Lovely Tech POS System","api_version":"1","app_version":"1.0.0","instance_id":"i","shop_uuid":"s","host":"10.9.9.9","port":8000}"#;
        let source: SocketAddr = "192.168.1.77:40000".parse().unwrap();
        let parsed = parse_udp_response(body, source).unwrap();
        assert_eq!(parsed.host, "192.168.1.77");
    }

    #[test]
    fn rejects_non_identity_udp_response() {
        let source: SocketAddr = "192.168.1.20:47891".parse().unwrap();
        assert!(parse_udp_response(b"{}", source).is_none());
        assert!(parse_udp_response(b"not json", source).is_none());
        assert!(parse_udp_response(
            br#"{"type":"other","product":"x","api_version":"1","app_version":"1","instance_id":"i"}"#,
            source
        )
        .is_none());
    }

    #[test]
    fn parses_http_discovery_info_response() {
        let payload = r#"{"product":"Lovely Tech POS System","protocol_version":1,"api_version":"1","app_version":"1.0.0","instance_id":"inst-2","branch_code":"MAIN","port":8000,"shop_uuid":"shop-2","shop_name":"Shop 2"}"#;
        let body = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        );
        let parsed = parse_http_discovery_response(
            body.as_bytes(),
            Ipv4Addr::new(192, 168, 1, 30),
            8000,
        )
        .unwrap();
        assert_eq!(parsed.host, "192.168.1.30");
        assert_eq!(parsed.source, "subnet");
        assert_eq!(parsed.shop_uuid.as_deref(), Some("shop-2"));
        assert_eq!(parsed.instance_id, "inst-2");
        assert_eq!(parsed.app_version, "1.0.0");
        assert_eq!(parsed.api_version, "1");
    }

    #[test]
    fn rejects_http_non_200_or_non_pos_body() {
        let host = Ipv4Addr::new(192, 168, 1, 30);
        assert!(parse_http_discovery_response(
            b"HTTP/1.1 500 Error\r\n\r\n{}",
            host,
            8000
        )
        .is_none());
        assert!(parse_http_discovery_response(
            b"HTTP/1.1 200 OK\r\n\r\n{\"hello\":\"world\"}",
            host,
            8000
        )
        .is_none());
    }

    #[test]
    fn dedup_prefers_udp_then_subnet_then_mdns_and_sorts() {
        let udp = vec![server("udp", "192.168.1.10", "shop-1", "inst-1")];
        let subnet = vec![
            server("subnet", "192.168.1.11", "shop-1", "inst-1"),
            server("subnet", "192.168.1.12", "shop-2", "inst-2"),
        ];
        let mdns = vec![
            server("mdns", "192.168.1.13", "shop-1", "inst-1"),
            server("mdns", "192.168.1.14", "shop-3", "inst-3"),
        ];
        let merged = merge_discovered(udp, subnet, mdns);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].source, "udp");
        assert_eq!(merged[0].host, "192.168.1.10");
        assert_eq!(merged[1].source, "subnet");
        assert_eq!(merged[1].host, "192.168.1.12");
        assert_eq!(merged[2].source, "mdns");
        assert_eq!(merged[2].host, "192.168.1.14");
    }

    #[test]
    fn dedup_keeps_distinct_instances_of_same_shop_uuid() {
        let udp = vec![
            server("udp", "192.168.1.10", "shop-1", "inst-1"),
            server("udp", "192.168.1.11", "shop-1", "inst-2"),
        ];
        let merged = merge_discovered(udp, Vec::new(), Vec::new());
        assert_eq!(merged.len(), 2);
    }

    #[test]
    fn builds_directed_broadcasts_per_interface() {
        let interfaces = vec![
            NetInterface {
                ip: Ipv4Addr::new(192, 168, 1, 10),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(10, 0, 5, 20),
                netmask: Ipv4Addr::new(255, 255, 0, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(127, 0, 0, 1),
                netmask: Ipv4Addr::new(255, 0, 0, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(192, 168, 1, 99),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            },
        ];
        let broadcasts = directed_broadcasts(&interfaces);
        assert_eq!(
            broadcasts,
            vec![
                Ipv4Addr::new(192, 168, 1, 255),
                Ipv4Addr::new(10, 0, 255, 255)
            ]
        );
    }

    #[test]
    fn probe_destinations_include_limited_and_per_interface_broadcasts() {
        let interfaces = vec![
            NetInterface {
                ip: Ipv4Addr::new(192, 168, 1, 10),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(10, 0, 5, 20),
                netmask: Ipv4Addr::new(255, 255, 0, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(127, 0, 0, 1),
                netmask: Ipv4Addr::new(255, 0, 0, 0),
            },
        ];
        assert_eq!(
            probe_destinations(&interfaces),
            vec![
                Ipv4Addr::BROADCAST,
                Ipv4Addr::new(192, 168, 1, 255),
                Ipv4Addr::new(10, 0, 255, 255),
            ]
        );
    }

    #[test]
    fn builds_local_24_subnet_hosts_without_network_broadcast_or_self() {
        let local = Ipv4Addr::new(192, 168, 1, 100);
        let hosts = subnet_hosts(local);
        assert_eq!(hosts.len(), 253);
        assert!(!hosts.contains(&local));
        assert!(!hosts.contains(&Ipv4Addr::new(192, 168, 1, 0)));
        assert!(!hosts.contains(&Ipv4Addr::new(192, 168, 1, 255)));
        assert!(hosts.contains(&Ipv4Addr::new(192, 168, 1, 1)));
        assert!(hosts.contains(&Ipv4Addr::new(192, 168, 1, 254)));
    }

    #[test]
    fn chooses_private_local_ipv4() {
        let interfaces = vec![
            NetInterface {
                ip: Ipv4Addr::new(198, 51, 100, 5),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            },
            NetInterface {
                ip: Ipv4Addr::new(192, 168, 1, 10),
                netmask: Ipv4Addr::new(255, 255, 255, 0),
            },
        ];
        assert_eq!(
            choose_local_ipv4(&interfaces),
            Some(Ipv4Addr::new(192, 168, 1, 10))
        );
    }

    #[test]
    fn zero_timeout_returns_empty_without_panicking() {
        assert!(discover_lan_servers_blocking(0).is_empty());
    }
}
