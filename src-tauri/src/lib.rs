use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{
    image::Image,
    menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, Position, Runtime, State, WebviewWindow,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

#[derive(Debug, Clone, Copy)]
struct SpeciesMeta {
    id: &'static str,
    name: &'static str,
    can_fly: bool,
    evolves_to: Option<&'static str>,
    evolve_xp: u32,
}

const SPECIES: &[SpeciesMeta] = &[
    SpeciesMeta { id: "0147", name: "Dratini",    can_fly: false, evolves_to: Some("0148"), evolve_xp: 60 },
    SpeciesMeta { id: "0148", name: "Dragonair",  can_fly: true,  evolves_to: Some("0149"), evolve_xp: 100 },
    SpeciesMeta { id: "0149", name: "Dragonite",  can_fly: true,  evolves_to: None,         evolve_xp: 0 },
    SpeciesMeta { id: "0243", name: "Raikou",     can_fly: false, evolves_to: None,         evolve_xp: 0 },
    SpeciesMeta { id: "0390", name: "Chimchar",   can_fly: false, evolves_to: Some("0391"), evolve_xp: 60 },
    SpeciesMeta { id: "0391", name: "Monferno",   can_fly: false, evolves_to: Some("0392"), evolve_xp: 100 },
    SpeciesMeta { id: "0392", name: "Infernape",  can_fly: false, evolves_to: None,         evolve_xp: 0 },
    SpeciesMeta { id: "0495", name: "Snivy",      can_fly: false, evolves_to: Some("0496"), evolve_xp: 60 },
    SpeciesMeta { id: "0496", name: "Servine",    can_fly: false, evolves_to: Some("0497"), evolve_xp: 100 },
    SpeciesMeta { id: "0497", name: "Serperior",  can_fly: false, evolves_to: None,         evolve_xp: 0 },
];

fn species_meta(id: &str) -> &'static SpeciesMeta {
    SPECIES
        .iter()
        .find(|s| s.id == id)
        .unwrap_or(&SPECIES[2]) // Default: Dragonite
}

fn portrait_bytes(id: &str) -> &'static [u8] {
    match id {
        "0147" => include_bytes!("../../ui/sprites/0147/portrait.png"),
        "0148" => include_bytes!("../../ui/sprites/0148/portrait.png"),
        "0149" => include_bytes!("../../ui/sprites/0149/portrait.png"),
        "0243" => include_bytes!("../../ui/sprites/0243/portrait.png"),
        "0390" => include_bytes!("../../ui/sprites/0390/portrait.png"),
        "0391" => include_bytes!("../../ui/sprites/0391/portrait.png"),
        "0392" => include_bytes!("../../ui/sprites/0392/portrait.png"),
        "0495" => include_bytes!("../../ui/sprites/0495/portrait.png"),
        "0496" => include_bytes!("../../ui/sprites/0496/portrait.png"),
        "0497" => include_bytes!("../../ui/sprites/0497/portrait.png"),
        _ => include_bytes!("../icons/32x32.png"),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct UserPrefs {
    pokemon_id: String,
    desktop_only: bool,
    evolution_mode: bool,
    xp: u32,
    pixel_scale: u32,
    follow_cursor: bool,
    sound_enabled: bool,
    autostart_initialized: bool,
}

impl Default for UserPrefs {
    fn default() -> Self {
        Self {
            pokemon_id: "0149".to_string(),
            desktop_only: false,
            evolution_mode: false,
            xp: 0,
            pixel_scale: 3,
            follow_cursor: false,
            sound_enabled: true,
            autostart_initialized: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Hitbox {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Serialize)]
struct WorkAreaRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Serialize)]
struct DesktopInfo {
    work_area: WorkAreaRect,
    virtual_bounds: WorkAreaRect,
    scale_factor: f64,
    win_x: i32,
    win_y: i32,
    win_width: u32,
    win_height: u32,
    prefs: UserPrefs,
}

#[derive(Debug, Clone, Serialize)]
struct CursorSnapshot {
    x: f64,
    y: f64,
    inside: bool,
}

#[derive(Debug, Clone, Serialize)]
struct PetCommandPayload {
    action: String,
    value: Option<serde_json::Value>,
}

struct SharedState {
    prefs: Mutex<UserPrefs>,
    state_path: Mutex<Option<PathBuf>>,
    hitbox: Mutex<Hitbox>,
    dragging: AtomicBool,
    drag_offset: Mutex<(f64, f64)>,
    menu_open: AtomicBool,
    ignoring_cursor: AtomicBool,
    sleeping: AtomicBool,
    visible: AtomicBool,
}

impl Default for SharedState {
    fn default() -> Self {
        Self {
            prefs: Mutex::new(UserPrefs::default()),
            state_path: Mutex::new(None),
            hitbox: Mutex::new(Hitbox {
                x: 65.0,
                y: 80.0,
                w: 130.0,
                h: 150.0,
            }),
            dragging: AtomicBool::new(false),
            drag_offset: Mutex::new((130.0, 150.0)),
            menu_open: AtomicBool::new(false),
            ignoring_cursor: AtomicBool::new(false),
            sleeping: AtomicBool::new(false),
            visible: AtomicBool::new(true),
        }
    }
}

fn load_prefs(path: &PathBuf) -> UserPrefs {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<UserPrefs>(&s).ok())
        .map(|mut p| {
            if !SPECIES.iter().any(|sp| sp.id == p.pokemon_id) {
                p.pokemon_id = "0149".to_string();
            }
            p.pixel_scale = p.pixel_scale.clamp(2, 4);
            p
        })
        .unwrap_or_default()
}

fn save_prefs(state: &SharedState) {
    let path = state.state_path.lock().ok().and_then(|g| g.clone());
    let prefs = state.prefs.lock().ok().map(|g| g.clone());
    if let (Some(p), Some(data)) = (path, prefs) {
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&data) {
            let _ = fs::write(p, json);
        }
    }
}

fn apply_window_layer<R: Runtime>(window: &WebviewWindow<R>, desktop_only: bool) {
    if desktop_only {
        let _ = window.set_always_on_top(false);
        let _ = window.set_always_on_bottom(true);
    } else {
        let _ = window.set_always_on_bottom(false);
        let _ = window.set_always_on_top(true);
    }
}

fn compute_desktop_info<R: Runtime>(
    window: &WebviewWindow<R>,
    state: &SharedState,
) -> Result<DesktopInfo, String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "No monitor found".to_string())?;

    let wa = monitor.work_area();
    let work_area = WorkAreaRect {
        x: wa.position.x,
        y: wa.position.y,
        width: wa.size.width,
        height: wa.size.height,
    };

    let mut min_x = work_area.x;
    let mut min_y = work_area.y;
    let mut max_x = work_area.x + work_area.width as i32;
    let mut max_y = work_area.y + work_area.height as i32;

    if let Ok(monitors) = window.available_monitors() {
        for m in monitors {
            let mwa = m.work_area();
            min_x = min_x.min(mwa.position.x);
            min_y = min_y.min(mwa.position.y);
            max_x = max_x.max(mwa.position.x + mwa.size.width as i32);
            max_y = max_y.max(mwa.position.y + mwa.size.height as i32);
        }
    }

    let virtual_bounds = WorkAreaRect {
        x: min_x,
        y: min_y,
        width: (max_x - min_x).max(1) as u32,
        height: (max_y - min_y).max(1) as u32,
    };

    let scale_factor = window.scale_factor().unwrap_or(1.0);
    let pos = window
        .outer_position()
        .unwrap_or(PhysicalPosition::new(work_area.x, work_area.y));
    let size = window
        .outer_size()
        .unwrap_or(tauri::PhysicalSize::new(260, 260));
    let prefs = state.prefs.lock().map(|g| g.clone()).unwrap_or_default();

    Ok(DesktopInfo {
        work_area,
        virtual_bounds,
        scale_factor,
        win_x: pos.x,
        win_y: pos.y,
        win_width: size.width,
        win_height: size.height,
        prefs,
    })
}

fn build_pet_menu<R: Runtime>(
    app: &AppHandle<R>,
    state: &SharedState,
) -> tauri::Result<Menu<R>> {
    let prefs = state.prefs.lock().map(|g| g.clone()).unwrap_or_default();
    let meta = species_meta(&prefs.pokemon_id);
    let sleeping = state.sleeping.load(Ordering::Relaxed);
    let visible = state.visible.load(Ordering::Relaxed);

    let mut builder = MenuBuilder::new(app);

    if meta.can_fly {
        let fly_item = MenuItemBuilder::with_id("fly", "Volar por el escritorio").build(app)?;
        builder = builder.item(&fly_item);
    } else {
        let dash_item = MenuItemBuilder::with_id("dash", "Correr por la barra").build(app)?;
        builder = builder.item(&dash_item);
    }

    let walk_item = MenuItemBuilder::with_id("walk", "Pasear").build(app)?;
    let sleep_label = if sleeping { "Despertar" } else { "Echar una siesta" };
    let sleep_item = MenuItemBuilder::with_id("sleep", sleep_label).build(app)?;
    let spin_item = MenuItemBuilder::with_id("spin", "Hacer un giro").build(app)?;
    builder = builder.items(&[&walk_item, &sleep_item, &spin_item]);

    if prefs.evolution_mode {
        builder = builder.separator();
        let feed_item = MenuItemBuilder::with_id("feed", "Dar una baya").build(app)?;
        builder = builder.item(&feed_item);

        if let Some(next_id) = meta.evolves_to {
            let next_name = species_meta(next_id).name;
            if prefs.xp >= meta.evolve_xp {
                let evo_item = MenuItemBuilder::with_id(
                    "evolve_now",
                    format!("¡Evolucionar a {}!", next_name),
                )
                .build(app)?;
                builder = builder.item(&evo_item);
            } else {
                let prog_item = MenuItemBuilder::with_id(
                    "evo_progress",
                    format!("Cariño: {}/{} → {}", prefs.xp, meta.evolve_xp, next_name),
                )
                .enabled(false)
                .build(app)?;
                builder = builder.item(&prog_item);
            }
        } else {
            let max_item = MenuItemBuilder::with_id("evo_max", "Fase final")
                .enabled(false)
                .build(app)?;
            builder = builder.item(&max_item);
        }
    }

    // Pokémon selector submenu
    let mut poke_sub = SubmenuBuilder::new(app, "Elegir Pokémon");
    let groups: &[&[&str]] = &[
        &["0147", "0148", "0149"],
        &["0243"],
        &["0390", "0391", "0392"],
        &["0495", "0496", "0497"],
    ];
    for (gi, group) in groups.iter().enumerate() {
        if gi > 0 {
            poke_sub = poke_sub.separator();
        }
        for &id in *group {
            let sp = species_meta(id);
            let item = CheckMenuItemBuilder::with_id(format!("poke:{}", id), sp.name)
                .checked(prefs.pokemon_id == id)
                .build(app)?;
            poke_sub = poke_sub.item(&item);
        }
    }
    let poke_menu = poke_sub.build()?;

    let desktop_item = CheckMenuItemBuilder::with_id("toggle_desktop_only", "Solo en el escritorio")
        .checked(prefs.desktop_only)
        .build(app)?;
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart_item =
        CheckMenuItemBuilder::with_id("toggle_autostart", "Iniciar al encender el PC")
            .checked(autostart_enabled)
            .build(app)?;
    let evo_toggle = CheckMenuItemBuilder::with_id("toggle_evolution", "Modo evolución (cuidados)")
        .checked(prefs.evolution_mode)
        .build(app)?;
    let follow_item = CheckMenuItemBuilder::with_id("toggle_follow", "Seguir al cursor")
        .checked(prefs.follow_cursor)
        .build(app)?;
    let sound_item = CheckMenuItemBuilder::with_id("toggle_sound", "Sonido retro")
        .checked(prefs.sound_enabled)
        .build(app)?;

    let s2 = CheckMenuItemBuilder::with_id("scale_2", "Pequeño (2x)")
        .checked(prefs.pixel_scale == 2)
        .build(app)?;
    let s3 = CheckMenuItemBuilder::with_id("scale_3", "Mediano (3x)")
        .checked(prefs.pixel_scale == 3)
        .build(app)?;
    let s4 = CheckMenuItemBuilder::with_id("scale_4", "Grande (4x)")
        .checked(prefs.pixel_scale == 4)
        .build(app)?;
    let size_submenu = SubmenuBuilder::new(app, "Tamaño")
        .items(&[&s2, &s3, &s4])
        .build()?;

    let vis_label = if visible {
        format!("Ocultar a {}", meta.name)
    } else {
        format!("Mostrar a {}", meta.name)
    };
    let vis_item = MenuItemBuilder::with_id("toggle_visible", vis_label).build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Salir").build(app)?;

    builder
        .separator()
        .item(&poke_menu)
        .separator()
        .items(&[
            &desktop_item,
            &autostart_item,
            &evo_toggle,
            &follow_item,
            &sound_item,
            &size_submenu,
        ])
        .separator()
        .items(&[&vis_item, &quit_item])
        .build()
}

fn refresh_tray<R: Runtime>(app: &AppHandle<R>, state: &SharedState) {
    let prefs = state.prefs.lock().map(|g| g.clone()).unwrap_or_default();
    let meta = species_meta(&prefs.pokemon_id);

    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_pet_menu(app, state) {
            let _ = tray.set_menu(Some(menu));
        }
        let tip = if prefs.evolution_mode {
            if let Some(next_id) = meta.evolves_to {
                format!(
                    "{} — {}/{} EXP (→ {})",
                    meta.name,
                    prefs.xp,
                    meta.evolve_xp,
                    species_meta(next_id).name
                )
            } else {
                format!("{} — Fase final", meta.name)
            }
        } else {
            meta.name.to_string()
        };
        let _ = tray.set_tooltip(Some(&tip));
        if let Ok(img) = Image::from_bytes(portrait_bytes(&prefs.pokemon_id)) {
            let _ = tray.set_icon(Some(img));
        }
    }

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_title(meta.name);
    }
}

fn handle_menu_action<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let state = app.state::<Arc<SharedState>>();
    let win = app.get_webview_window("main");

    let emit_cmd = |action: &str, value: Option<serde_json::Value>| {
        if let Some(ref w) = win {
            let _ = w.emit(
                "pet:command",
                PetCommandPayload {
                    action: action.to_string(),
                    value,
                },
            );
        }
    };

    if let Some(poke_id) = id.strip_prefix("poke:") {
        if SPECIES.iter().any(|s| s.id == poke_id) {
            if let Ok(mut p) = state.prefs.lock() {
                if p.pokemon_id != poke_id {
                    p.pokemon_id = poke_id.to_string();
                    p.xp = 0;
                }
            }
            state.sleeping.store(false, Ordering::Relaxed);
            save_prefs(&state);
            emit_cmd("select_pokemon", Some(serde_json::json!(poke_id)));
            refresh_tray(app, &state);
        }
        return;
    }

    match id {
        "fly" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("fly", None);
        }
        "dash" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("dash", None);
        }
        "walk" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("walk", None);
        }
        "sleep" => {
            let next = !state.sleeping.load(Ordering::Relaxed);
            state.sleeping.store(next, Ordering::Relaxed);
            emit_cmd(if next { "sleep" } else { "wake" }, None);
        }
        "spin" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("spin", None);
        }
        "feed" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("feed", None);
        }
        "evolve_now" => {
            state.sleeping.store(false, Ordering::Relaxed);
            emit_cmd("evolve", None);
        }
        "toggle_desktop_only" => {
            let next = if let Ok(mut p) = state.prefs.lock() {
                p.desktop_only = !p.desktop_only;
                p.desktop_only
            } else {
                false
            };
            save_prefs(&state);
            if let Some(ref w) = win {
                apply_window_layer(w, next);
            }
            emit_cmd("desktop_only", Some(serde_json::json!(next)));
        }
        "toggle_autostart" => {
            let mgr = app.autolaunch();
            let currently = mgr.is_enabled().unwrap_or(false);
            let next = !currently;
            if next {
                let _ = mgr.enable();
            } else {
                let _ = mgr.disable();
            }
            if let Ok(mut p) = state.prefs.lock() {
                p.autostart_initialized = true;
            }
            save_prefs(&state);
            emit_cmd("autostart", Some(serde_json::json!(next)));
        }
        "toggle_evolution" => {
            let next = if let Ok(mut p) = state.prefs.lock() {
                p.evolution_mode = !p.evolution_mode;
                p.evolution_mode
            } else {
                false
            };
            save_prefs(&state);
            emit_cmd("evolution_mode", Some(serde_json::json!(next)));
        }
        "toggle_follow" => {
            let next = if let Ok(mut p) = state.prefs.lock() {
                p.follow_cursor = !p.follow_cursor;
                p.follow_cursor
            } else {
                false
            };
            if next {
                state.sleeping.store(false, Ordering::Relaxed);
            }
            save_prefs(&state);
            emit_cmd("follow", Some(serde_json::json!(next)));
        }
        "toggle_sound" => {
            let next = if let Ok(mut p) = state.prefs.lock() {
                p.sound_enabled = !p.sound_enabled;
                p.sound_enabled
            } else {
                true
            };
            save_prefs(&state);
            emit_cmd("sound", Some(serde_json::json!(next)));
        }
        "scale_2" | "scale_3" | "scale_4" => {
            let s = match id {
                "scale_2" => 2,
                "scale_4" => 4,
                _ => 3,
            };
            if let Ok(mut p) = state.prefs.lock() {
                p.pixel_scale = s;
            }
            save_prefs(&state);
            emit_cmd("scale", Some(serde_json::json!(s)));
        }
        "toggle_visible" => {
            if let Some(ref w) = win {
                let next = !state.visible.load(Ordering::Relaxed);
                state.visible.store(next, Ordering::Relaxed);
                if next {
                    let _ = w.show();
                    let desktop_only = state.prefs.lock().map(|g| g.desktop_only).unwrap_or(false);
                    apply_window_layer(w, desktop_only);
                } else {
                    let _ = w.hide();
                }
            }
        }
        "quit" => {
            save_prefs(&state);
            app.exit(0);
            return;
        }
        _ => return,
    }

    refresh_tray(app, &state);
}

#[tauri::command]
fn pet_ready(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<SharedState>>,
) -> Result<DesktopInfo, String> {
    let mut info = compute_desktop_info(&window, &state)?;
    let start_x = info.work_area.x + info.work_area.width as i32 - info.win_width as i32 - 60;
    let start_y = info.work_area.y + info.work_area.height as i32 - info.win_height as i32;
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(start_x, start_y)));
    let _ = window.show();
    apply_window_layer(&window, info.prefs.desktop_only);
    let _ = window.set_ignore_cursor_events(true);
    state.ignoring_cursor.store(true, Ordering::Relaxed);
    state.visible.store(true, Ordering::Relaxed);
    refresh_tray(&app, &state);

    info.win_x = start_x;
    info.win_y = start_y;
    Ok(info)
}

#[tauri::command]
fn get_desktop_info(
    window: WebviewWindow,
    state: State<'_, Arc<SharedState>>,
) -> Result<DesktopInfo, String> {
    compute_desktop_info(&window, &state)
}

#[tauri::command]
fn set_window_pos(window: WebviewWindow, x: i32, y: i32) {
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
}

#[tauri::command]
fn set_hitbox(state: State<'_, Arc<SharedState>>, x: f64, y: f64, w: f64, h: f64) {
    if let Ok(mut hb) = state.hitbox.lock() {
        *hb = Hitbox { x, y, w, h };
    }
}

#[tauri::command]
fn set_sleeping_state(app: AppHandle, state: State<'_, Arc<SharedState>>, sleeping: bool) {
    let prev = state.sleeping.swap(sleeping, Ordering::Relaxed);
    if prev != sleeping {
        refresh_tray(&app, &state);
    }
}

#[tauri::command]
fn sync_progress(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    pokemon_id: String,
    xp: u32,
) {
    let changed = if let Ok(mut p) = state.prefs.lock() {
        let diff = p.pokemon_id != pokemon_id || p.xp != xp;
        if SPECIES.iter().any(|s| s.id == pokemon_id) {
            p.pokemon_id = pokemon_id;
        }
        p.xp = xp;
        diff
    } else {
        false
    };
    if changed {
        save_prefs(&state);
        refresh_tray(&app, &state);
    }
}

#[tauri::command]
fn start_drag(
    window: WebviewWindow,
    state: State<'_, Arc<SharedState>>,
    offset_x: f64,
    offset_y: f64,
) {
    let sf = window.scale_factor().unwrap_or(1.0);
    if let Ok(mut off) = state.drag_offset.lock() {
        *off = (offset_x * sf, offset_y * sf);
    }
    state.dragging.store(true, Ordering::Relaxed);
    state.ignoring_cursor.store(false, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(false);
}

#[tauri::command]
fn end_drag(window: WebviewWindow, state: State<'_, Arc<SharedState>>) -> (i32, i32) {
    state.dragging.store(false, Ordering::Relaxed);
    let desktop_only = state.prefs.lock().map(|g| g.desktop_only).unwrap_or(false);
    if desktop_only {
        apply_window_layer(&window, true);
    }
    let pos = window
        .outer_position()
        .unwrap_or(PhysicalPosition::new(0, 0));
    (pos.x, pos.y)
}

#[tauri::command]
fn get_cursor_pos(
    window: WebviewWindow,
    state: State<'_, Arc<SharedState>>,
) -> Option<CursorSnapshot> {
    let c = window.cursor_position().ok()?;
    let pos = window.outer_position().ok()?;
    let sf = window.scale_factor().unwrap_or(1.0);
    let hb = *state.hitbox.lock().ok()?;
    let lx = (c.x - pos.x as f64) / sf;
    let ly = (c.y - pos.y as f64) / sf;
    let inside = lx >= hb.x && lx <= hb.x + hb.w && ly >= hb.y && ly <= hb.y + hb.h;
    Some(CursorSnapshot {
        x: c.x,
        y: c.y,
        inside,
    })
}

#[tauri::command]
fn open_context_menu(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<SharedState>>,
) -> Result<(), String> {
    state.menu_open.store(true, Ordering::Relaxed);
    state.ignoring_cursor.store(false, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(false);

    let menu = build_pet_menu(&app, &state).map_err(|e| e.to_string())?;
    let res = window.popup_menu(&menu).map_err(|e| e.to_string());

    state.menu_open.store(false, Ordering::Relaxed);
    let desktop_only = state.prefs.lock().map(|g| g.desktop_only).unwrap_or(false);
    if desktop_only {
        apply_window_layer(&window, true);
    }
    res
}

fn spawn_cursor_tracker<R: Runtime>(app: AppHandle<R>, state: Arc<SharedState>) {
    std::thread::spawn(move || loop {
        let is_dragging = state.dragging.load(Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(if is_dragging { 12 } else { 35 }));

        if !state.visible.load(Ordering::Relaxed) {
            continue;
        }

        let Some(window) = app.get_webview_window("main") else {
            continue;
        };

        if is_dragging {
            if let Ok(cursor) = window.cursor_position() {
                let (ox, oy) = state
                    .drag_offset
                    .lock()
                    .map(|g| *g)
                    .unwrap_or((130.0, 150.0));
                let nx = (cursor.x - ox).round() as i32;
                let ny = (cursor.y - oy).round() as i32;
                let _ = window.set_position(Position::Physical(PhysicalPosition::new(nx, ny)));
            }
            continue;
        }

        if state.menu_open.load(Ordering::Relaxed) {
            if state.ignoring_cursor.swap(false, Ordering::Relaxed) {
                let _ = window.set_ignore_cursor_events(false);
            }
            continue;
        }

        if let (Ok(cursor), Ok(pos)) = (window.cursor_position(), window.outer_position()) {
            let sf = window.scale_factor().unwrap_or(1.0);
            let hb = state.hitbox.lock().map(|g| *g).unwrap_or(Hitbox {
                x: 65.0,
                y: 80.0,
                w: 130.0,
                h: 150.0,
            });
            let lx = (cursor.x - pos.x as f64) / sf;
            let ly = (cursor.y - pos.y as f64) / sf;
            let inside = lx >= hb.x && lx <= hb.x + hb.w && ly >= hb.y && ly <= hb.y + hb.h;
            let should_ignore = !inside;
            let prev = state.ignoring_cursor.swap(should_ignore, Ordering::Relaxed);
            if prev != should_ignore {
                let _ = window.set_ignore_cursor_events(should_ignore);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared = Arc::new(SharedState::default());

    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            pet_ready,
            get_desktop_info,
            set_window_pos,
            set_hitbox,
            set_sleeping_state,
            sync_progress,
            start_drag,
            end_drag,
            get_cursor_pos,
            open_context_menu
        ])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            if let Ok(dir) = app.path().app_data_dir() {
                let path = dir.join("state.json");
                let loaded = load_prefs(&path);
                if let Ok(mut p) = shared.prefs.lock() {
                    *p = loaded;
                }
                if let Ok(mut sp) = shared.state_path.lock() {
                    *sp = Some(path);
                }
            }

            // Enable launch-at-login automatically on first release run
            #[cfg(not(debug_assertions))]
            {
                let should_init = shared
                    .prefs
                    .lock()
                    .map(|p| !p.autostart_initialized)
                    .unwrap_or(false);
                if should_init {
                    let _ = app.autolaunch().enable();
                    if let Ok(mut p) = shared.prefs.lock() {
                        p.autostart_initialized = true;
                    }
                    save_prefs(&shared);
                }
            }

            let handle = app.handle().clone();
            let menu = build_pet_menu(&handle, &shared)?;
            let initial_id = shared
                .prefs
                .lock()
                .map(|g| g.pokemon_id.clone())
                .unwrap_or_else(|_| "0149".to_string());
            let icon = Image::from_bytes(portrait_bytes(&initial_id))?;

            TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .tooltip(species_meta(&initial_id).name)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        let state = app.state::<Arc<SharedState>>();
                        if let Some(w) = app.get_webview_window("main") {
                            state.visible.store(true, Ordering::Relaxed);
                            let _ = w.show();
                            let desktop_only =
                                state.prefs.lock().map(|g| g.desktop_only).unwrap_or(false);
                            apply_window_layer(&w, desktop_only);
                            refresh_tray(app, &state);
                        }
                    }
                })
                .build(app)?;

            app.on_menu_event(|app, event| {
                handle_menu_action(app, event.id().as_ref());
            });

            spawn_cursor_tracker(handle, shared);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running PokeWidget");
}
