import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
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

// Agrupa los cambios para que el menú sea legible: una extensión o una carpeta
// profunda con cientos de archivos cuenta como una sola línea.
function agruparCambios(c) {
    const grupos = new Map();
    const sumar = clave => grupos.set(clave, (grupos.get(clave) ?? 0) + 1);
    for (const rel of c?.archivos ?? []) {
        const partes = rel.split('/');
        if (rel.startsWith(RAIZ_EXT))
            sumar(`Extensión ${partes[4]}`);
        else if (partes.length > 3)
            sumar(`Archivos en ~/${partes.slice(0, 3).join('/')}`);
        else
            sumar(`Archivo ~/${rel}`);
    }
    for (const k of c?.ajustes ?? []) {
        const seccion = k.slice(0, k.lastIndexOf('/')).replace(/^\/org\/gnome\//, '');
        sumar(`Ajustes de ${seccion || '/'}`);
    }
    if (c?.programa)
        sumar('Actualización de TwinSync');
    return [...grupos.entries()].map(([texto, n]) => n > 1 ? `${texto} (${n})` : texto);
}

const totalCambios = c => (c?.archivos?.length ?? 0) + (c?.ajustes?.length ?? 0) + (c?.programa ? 1 : 0);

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

        if (cambios) {
            const grupos = agruparCambios(e.cambios);
            const sub = new PopupMenu.PopupSubMenuMenuItem(`Ver cambios (${cambios})`);
            for (const g of grupos.slice(0, 25))
                sub.menu.addMenuItem(new PopupMenu.PopupMenuItem(g, {reactive: false}));
            if (grupos.length > 25)
                sub.menu.addMenuItem(new PopupMenu.PopupMenuItem(`… y ${grupos.length - 25} grupos más`, {reactive: false}));
            menu.addMenuItem(sub);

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
