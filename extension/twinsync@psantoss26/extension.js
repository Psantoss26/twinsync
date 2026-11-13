import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// Se evalúa una sola vez por proceso de GNOME Shell: sirve para saber si la sesión
// se ha reiniciado después de que gemelo instalara extensiones nuevas.
const SHELL_INICIO = Date.now();
const DIR_ESTADO = GLib.build_filenamev([GLib.get_user_state_dir(), 'gemelo']);
const ESTADO = GLib.build_filenamev([DIR_ESTADO, 'estado.json']);
const REGISTRO = GLib.build_filenamev([DIR_ESTADO, 'registro.log']);

function rutaGemelo() {
    const local = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'gemelo']);
    if (GLib.file_test(local, GLib.FileTest.IS_EXECUTABLE))
        return local;
    return GLib.find_program_in_path('gemelo');
}

function hace(iso) {
    if (!iso)
        return 'nunca';
    const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (min < 1)
        return 'ahora mismo';
    if (min < 60)
        return `hace ${min} min`;
    const h = Math.round(min / 60);
    if (h < 48)
        return `hace ${h} h`;
    return `hace ${Math.round(h / 24)} días`;
}

const nombre = id => id.split(':').slice(1).join(':');

const RAIZ_EXT = '.local/share/gnome-shell/extensions/';

// Grupo de cada archivo: una extensión o una carpeta profunda con cientos de
// archivos se enseña como un solo bloque.
function grupoArchivo(rel) {
    const partes = rel.split('/');
    if (rel.startsWith(RAIZ_EXT))
        return `Extensión ${partes[4]}`;
    if (partes.length > 3)
        return `~/${partes.slice(0, 3).join('/')}`;
    return 'Archivos sueltos';
}

const MAX_POR_GRUPO = 15;

// Secciones de la ventana de detalle: [{titulo, filas: [{texto, detalle, nivel}]}].
function seccionesDeCambios(c, p, principal) {
    const secciones = [];
    const archivos = c?.archivos ?? [];
    if (archivos.length) {
        const grupos = new Map();
        for (const rel of archivos) {
            const g = grupoArchivo(rel);
            if (!grupos.has(g))
                grupos.set(g, []);
            grupos.get(g).push(rel);
        }
        const filas = [];
        for (const [g, lista] of grupos) {
            filas.push({texto: lista.length > 1 ? `${g} (${lista.length})` : g, nivel: 0});
            for (const rel of lista.slice(0, MAX_POR_GRUPO))
                filas.push({texto: `~/${rel}`, nivel: 1});
            if (lista.length > MAX_POR_GRUPO)
                filas.push({texto: `… y ${lista.length - MAX_POR_GRUPO} más`, nivel: 1});
        }
        secciones.push({titulo: `Archivos (${archivos.length})`, filas});
    }
    const ajustes = c?.ajustes ?? [];
    if (ajustes.length) {
        const valores = c?.valores ?? {};
        const filas = ajustes.map(k => {
            const [antes, despues] = valores[k] ?? [];
            const corto = k.replace(/^\/org\/gnome\//, '').replace(/^\/org\//, '');
            let detalle = null;
            if (antes !== undefined || despues !== undefined)
                detalle = `${antes ?? '(sin valor)'}  →  ${despues ?? '(se quita)'}`;
            return {texto: corto, detalle, nivel: 0};
        });
        secciones.push({titulo: `Ajustes de GNOME (${ajustes.length})`, filas});
    }
    if (c?.programa)
        secciones.push({titulo: 'TwinSync', filas: [{texto: 'Nueva versión del programa y de esta extensión', nivel: 0}]});
    if (c?.grub)
        secciones.push({titulo: 'GRUB', filas: [{texto: 'Tema o ajustes del menú de arranque', nivel: 0}]});
    const lista = (titulo, ids) => {
        if (ids?.length)
            secciones.push({titulo: `${titulo} (${ids.length})`, filas: ids.map(t => ({texto: t, nivel: 0}))});
    };
    if (principal) {
        lista('Apps nuevas', c?.apps_nuevas);
        lista('Apps desinstaladas', c?.apps_quitadas);
    } else {
        lista('Apps y repositorios por instalar', [...(p?.fuentes ?? []), ...(p?.instalar ?? [])]);
        lista('Desinstaladas en el sobremesa', p?.quitar);
        lista('.deb para instalar a mano', p?.sueltos);
    }
    return secciones;
}

function etiqueta(texto, clase) {
    const l = new St.Label({text: texto, style_class: clase, x_expand: true});
    l.clutter_text.line_wrap = true;
    l.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    l.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return l;
}

function abrirDialogo(titulo, subtitulo, secciones, botones) {
    const dialogo = new ModalDialog.ModalDialog({styleClass: 'twinsync-dialogo', destroyOnClose: true});
    const caja = dialogo.contentLayout;
    caja.add_child(etiqueta(titulo, 'twinsync-dialogo-titulo'));
    caja.add_child(etiqueta(subtitulo, 'twinsync-dialogo-subtitulo'));

    const lista = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'twinsync-lista-caja'});
    if (!secciones.length)
        lista.add_child(etiqueta('No hay cambios.', 'twinsync-fila'));
    for (const sec of secciones) {
        lista.add_child(etiqueta(sec.titulo, 'twinsync-seccion'));
        for (const f of sec.filas) {
            lista.add_child(etiqueta(f.texto, f.nivel ? 'twinsync-fila twinsync-fila-hija' : 'twinsync-fila'));
            if (f.detalle)
                lista.add_child(etiqueta(f.detalle, 'twinsync-fila twinsync-fila-hija twinsync-valor'));
        }
    }
    const scroll = new St.ScrollView({
        style_class: 'twinsync-lista',
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: false,
        x_expand: true,
        y_expand: true,
    });
    scroll.child = lista;
    caja.add_child(scroll);

    dialogo.setButtons(botones.map((b, i) => ({
        label: b.label,
        default: i === botones.length - 1,
        key: i === 0 ? Clutter.KEY_Escape : undefined,
        action: () => {
            dialogo.close();
            b.accion?.();
        },
    })));
    dialogo.open();
}

const totalCambios = c => (c?.archivos?.length ?? 0) + (c?.ajustes?.length ?? 0) +
    (c?.programa ? 1 : 0) + (c?.grub ? 1 : 0);

class Indicador {
    constructor(ext) {
        this._ext = ext;
        this._ocupado = null;
        this._estado = {};

        this.boton = new PanelMenu.Button(0.0, 'TwinSync', false);
        this._icono = new St.Icon({
            icon_name: 'emblem-synchronizing-symbolic',
            style_class: 'system-status-icon',
        });
        this.boton.add_child(this._icono);
        this.boton.menu.connect('open-state-changed', (_m, abierto) => {
            if (abierto)
                this._leer();
        });

        GLib.mkdir_with_parents(DIR_ESTADO, 0o755);
        this._monitor = Gio.File.new_for_path(DIR_ESTADO).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._monitorId = this._monitor.connect('changed', (_m, f, otro) => {
            if (f.get_basename() === 'estado.json' || otro?.get_basename() === 'estado.json')
                this._leer();
        });
        this._temporizador = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._pintar();
            return GLib.SOURCE_CONTINUE;
        });
        this._leer();
    }

    destroy() {
        if (this._temporizador)
            GLib.source_remove(this._temporizador);
        this._monitor?.disconnect(this._monitorId);
        this._monitor?.cancel();
        this.boton.destroy();
    }

    _leer() {
        try {
            const [, datos] = GLib.file_get_contents(ESTADO);
            this._estado = JSON.parse(new TextDecoder().decode(datos));
        } catch {
            this._estado = {};
        }
        this._pintar();
    }

    _pintar() {
        const e = this._estado;
        const p = e.pendientes ?? {};
        const porInstalar = [...(p.fuentes ?? []), ...(p.instalar ?? [])];
        const porQuitar = p.quitar ?? [];
        const sueltos = p.sueltos ?? [];
        const secundario = e.rol === 'secundario';
        const cambios = secundario ? totalCambios(e.cambios) : 0;
        // Solo si las extensiones llegaron después de arrancar esta sesión de GNOME.
        const reinicio = Boolean(e.reinicio_sesion) && Date.parse(e.reinicio_sesion) > SHELL_INICIO;

        let icono = 'emblem-synchronizing-symbolic';
        if (this._ocupado)
            icono = 'content-loading-symbolic';
        else if (e.resultado === 'error')
            icono = 'dialog-warning-symbolic';
        else if (cambios || porInstalar.length || porQuitar.length || reinicio)
            icono = 'software-update-available-symbolic';
        this._icono.icon_name = icono;

        const menu = this.boton.menu;
        menu.removeAll();

        const titulo = e.rol === 'secundario' ? 'Copia del sobremesa' : 'Equipo principal';
        const cabecera = new PopupMenu.PopupMenuItem(titulo, {reactive: false});
        cabecera.label.add_style_class_name('gemelo-titulo');
        menu.addMenuItem(cabecera);

        let linea;
        if (this._ocupado)
            linea = `${this._ocupado}…`;
        else if (!e.ultima_sync)
            linea = 'Aún no se ha sincronizado';
        else if (e.resultado === 'sin_conexion')
            linea = `Sin conexión con el NAS (${hace(e.ultima_sync)})`;
        else if (e.resultado === 'error')
            linea = `Error: ${e.mensaje}`;
        else if (secundario && cambios)
            linea = `${cambios} cambios del sobremesa sin aplicar`;
        else if (secundario)
            linea = `Al día con la captura ${hace(e.instantanea?.creado)}`;
        else
            linea = `Publicado ${hace(e.instantanea?.creado)} · comprobado ${hace(e.ultima_sync)}`;
        const estado = new PopupMenu.PopupMenuItem(linea, {reactive: false});
        estado.label.add_style_class_name('gemelo-detalle');
        menu.addMenuItem(estado);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Botón fijo: abre la ventana con el detalle de los cambios.
        const apps = porInstalar.length + porQuitar.length;
        const publicados = totalCambios(e.publicados) + (e.publicados?.apps_nuevas?.length ?? 0) +
            (e.publicados?.apps_quitadas?.length ?? 0);
        let textoVer;
        if (secundario)
            textoVer = cambios + apps ? `Ver cambios (${cambios + apps})` : 'Ver cambios · no hay ninguno';
        else
            textoVer = e.publicados ? `Ver lo último publicado (${publicados})` : 'Ver lo último publicado';
        const ver = new PopupMenu.PopupMenuItem(textoVer);
        ver.connect('activate', () => this._mostrarCambios());
        menu.addMenuItem(ver);

        if (cambios) {
            const aplicar = new PopupMenu.PopupMenuItem('Aplicar cambios');
            aplicar.label.add_style_class_name('gemelo-titulo');
            aplicar.setSensitive(!this._ocupado);
            aplicar.connect('activate', () => this._lanzar(['aplicar'], 'Aplicando cambios'));
            menu.addMenuItem(aplicar);
        }

        const sinc = new PopupMenu.PopupMenuItem(
            secundario ? 'Buscar cambios ahora' : 'Publicar cambios ahora');
        sinc.setSensitive(!this._ocupado);
        sinc.connect('activate', () => this._lanzar(['sincronizar'],
            secundario ? 'Buscando cambios' : 'Publicando'));
        menu.addMenuItem(sinc);

        if (porInstalar.length) {
            const sub = new PopupMenu.PopupSubMenuMenuItem(`Instalar ${porInstalar.length} del sobremesa`);
            for (const id of porInstalar.slice(0, 20))
                sub.menu.addMenuItem(new PopupMenu.PopupMenuItem(id, {reactive: false}));
            if (porInstalar.length > 20)
                sub.menu.addMenuItem(new PopupMenu.PopupMenuItem(`… y ${porInstalar.length - 20} más`, {reactive: false}));
            const todo = new PopupMenu.PopupMenuItem('Instalar todo');
            todo.setSensitive(!this._ocupado);
            todo.connect('activate', () => this._lanzar(['instalar'], 'Instalando'));
            sub.menu.addMenuItem(todo);
            menu.addMenuItem(sub);
        }

        if (porQuitar.length) {
            const sub = new PopupMenu.PopupSubMenuMenuItem(`Desinstalado en el sobremesa (${porQuitar.length})`);
            for (const id of porQuitar.slice(0, 20)) {
                const item = new PopupMenu.PopupMenuItem(`Quitar ${nombre(id)}`);
                item.setSensitive(!this._ocupado);
                item.connect('activate', () => this._lanzar(['quitar', id], `Desinstalando ${nombre(id)}`));
                sub.menu.addMenuItem(item);
            }
            sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const todas = new PopupMenu.PopupMenuItem('Desinstalar todas');
            todas.connect('activate', () => this._lanzar(['quitar', '--todo'], 'Desinstalando'));
            const mantener = new PopupMenu.PopupMenuItem('Mantenerlas en este equipo');
            mantener.connect('activate', () => this._lanzar(['ignorar', '--todo'], 'Guardando'));
            sub.menu.addMenuItem(todas);
            sub.menu.addMenuItem(mantener);
            menu.addMenuItem(sub);
        }

        if (sueltos.length) {
            const sub = new PopupMenu.PopupSubMenuMenuItem(`${sueltos.length} .deb para instalar a mano`);
            for (const s of sueltos)
                sub.menu.addMenuItem(new PopupMenu.PopupMenuItem(s, {reactive: false}));
            menu.addMenuItem(sub);
        }

        if (reinicio) {
            menu.addMenuItem(new PopupMenu.PopupMenuItem(
                'Cierra sesión para cargar las extensiones nuevas', {reactive: false}));
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const reg = new PopupMenu.PopupMenuItem('Ver registro');
        reg.connect('activate', () => {
            try {
                Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(REGISTRO, null), null);
            } catch (err) {
                Main.notify('TwinSync', `No se pudo abrir el registro: ${err.message}`);
            }
        });
        menu.addMenuItem(reg);
    }

    _mostrarCambios() {
        this.boton.menu.close();
        const e = this._estado;
        const cerrar = {label: 'Cerrar'};
        if (e.rol === 'secundario') {
            const p = e.pendientes ?? {};
            const n = totalCambios(e.cambios);
            const botones = [cerrar];
            if ((p.fuentes?.length ?? 0) + (p.instalar?.length ?? 0))
                botones.push({label: 'Instalar apps', accion: () => this._lanzar(['instalar'], 'Instalando')});
            if (n)
                botones.push({label: 'Aplicar cambios', accion: () => this._lanzar(['aplicar'], 'Aplicando cambios')});
            else
                botones.push({label: 'Buscar cambios', accion: () => this._lanzar(['sincronizar'], 'Buscando cambios')});
            const sub = n
                ? `Captura del sobremesa ${hace(e.instantanea?.creado)}. Nada se aplica hasta que pulses «Aplicar cambios»; lo que se sobrescriba se guarda en ~/.local/state/gemelo/copias.`
                : `Este equipo ya tiene la configuración de la captura ${hace(e.instantanea?.creado)}.`;
            abrirDialogo('Cambios del sobremesa', sub, seccionesDeCambios(e.cambios, p, false), botones);
        } else {
            const pub = e.publicados;
            let sub;
            if (!pub)
                sub = 'Aún no hay detalle: se verá a partir de la próxima publicación.';
            else if (pub.primera)
                sub = `Primera publicación (${hace(pub.creado)}): incluye toda la configuración.`;
            else
                sub = `Lo que cambió en la última publicación (${hace(pub.creado)}) respecto a la anterior.`;
            abrirDialogo('Último envío al portátil', sub, seccionesDeCambios(pub, null, true),
                [cerrar, {label: 'Publicar ahora', accion: () => this._lanzar(['sincronizar'], 'Publicando')}]);
        }
    }

    _lanzar(args, texto) {
        const gemelo = rutaGemelo();
        if (!gemelo) {
            Main.notify('TwinSync', 'No se encuentra el comando gemelo. Ejecuta instalar.sh.');
            return;
        }
        this.boton.menu.close();
        this._ocupado = texto;
        this._pintar();
        try {
            const proc = Gio.Subprocess.new([gemelo, ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                let salida = '';
                try {
                    [, salida] = p.communicate_utf8_finish(res);
                } catch (err) {
                    salida = err.message;
                }
                this._ocupado = null;
                if (!p.get_successful()) {
                    const ultima = (salida ?? '').trim().split('\n').pop() || 'falló';
                    Main.notify('TwinSync', ultima);
                }
                this._leer();
            });
        } catch (err) {
            this._ocupado = null;
            Main.notify('TwinSync', err.message);
            this._pintar();
        }
    }
}

export default class TwinSyncExtension extends Extension {
    enable() {
        this._indicador = new Indicador(this);
        Main.panel.addToStatusArea(this.uuid, this._indicador.boton);
    }

    disable() {
        this._indicador?.destroy();
        this._indicador = null;
    }
}
