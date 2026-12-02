export interface ShortcutDef {
  id: string;
  label: string;
  category: "archivo" | "seleccion" | "navegacion" | "general";
  mac: string;
  other: string;
}

export function detectIsMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad|ipod/i.test(platform) || /mac os x/i.test(navigator.userAgent);
}

export const EXPLORER_SHORTCUTS = {
  open: {
    id: "open",
    label: "Abrir carpeta / Vista previa",
    category: "archivo",
    mac: "↵",
    other: "Enter",
  },
  quickPreview: {
    id: "quickPreview",
    label: "Vista previa rápida",
    category: "archivo",
    mac: "Espacio",
    other: "Espacio",
  },
  rename: {
    id: "rename",
    label: "Renombrar / Editar",
    category: "archivo",
    mac: "F2",
    other: "F2",
  },
  copy: {
    id: "copy",
    label: "Copiar",
    category: "archivo",
    mac: "⌘C",
    other: "Ctrl+C",
  },
  cut: {
    id: "cut",
    label: "Cortar",
    category: "archivo",
    mac: "⌘X",
    other: "Ctrl+X",
  },
  paste: {
    id: "paste",
    label: "Pegar",
    category: "archivo",
    mac: "⌘V",
    other: "Ctrl+V",
  },
  undo: {
    id: "undo",
    label: "Deshacer",
    category: "general",
    mac: "⌘Z",
    other: "Ctrl+Z",
  },
  redo: {
    id: "redo",
    label: "Rehacer",
    category: "general",
    mac: "⇧⌘Z",
    other: "Ctrl+Y",
  },
  move: {
    id: "move",
    label: "Mover a...",
    category: "archivo",
    mac: "⇧M",
    other: "Shift+M",
  },
  star: {
    id: "star",
    label: "Marcar / Quitar favorito",
    category: "archivo",
    mac: "⇧S",
    other: "Shift+S",
  },
  download: {
    id: "download",
    label: "Descargar descifrado",
    category: "archivo",
    mac: "⇧D",
    other: "Shift+D",
  },
  delete: {
    id: "delete",
    label: "Mover a papelera / Eliminar definitivo",
    category: "archivo",
    mac: "⌫",
    other: "Supr",
  },
  restore: {
    id: "restore",
    label: "Restaurar desde papelera",
    category: "archivo",
    mac: "⇧R",
    other: "Shift+R",
  },
  selectAll: {
    id: "selectAll",
    label: "Seleccionar todo",
    category: "seleccion",
    mac: "⌘A",
    other: "Ctrl+A",
  },
  deselect: {
    id: "deselect",
    label: "Deseleccionar / Cerrar",
    category: "seleccion",
    mac: "Esc",
    other: "Esc",
  },
  newFolder: {
    id: "newFolder",
    label: "Nueva carpeta",
    category: "general",
    mac: "⇧N",
    other: "Shift+N",
  },
  upload: {
    id: "upload",
    label: "Subir archivos",
    category: "general",
    mac: "⇧U",
    other: "Shift+U",
  },
  parentFolder: {
    id: "parentFolder",
    label: "Subir a carpeta padre",
    category: "navegacion",
    mac: "⌘↑",
    other: "Alt+↑",
  },
  search: {
    id: "search",
    label: "Buscar",
    category: "navegacion",
    mac: "/ o ⌘F",
    other: "/ o Ctrl+F",
  },
  navDrive: {
    id: "navDrive",
    label: "Ir a Mi Nube",
    category: "navegacion",
    mac: "1",
    other: "1",
  },
  navRecent: {
    id: "navRecent",
    label: "Ir a Recientes",
    category: "navegacion",
    mac: "2",
    other: "2",
  },
  navStarred: {
    id: "navStarred",
    label: "Ir a Favoritos",
    category: "navegacion",
    mac: "3",
    other: "3",
  },
  navTrash: {
    id: "navTrash",
    label: "Ir a Papelera",
    category: "navegacion",
    mac: "4",
    other: "4",
  },
  viewMode: {
    id: "viewMode",
    label: "Cambiar vista (Cuadrícula / Previa / Lista)",
    category: "general",
    mac: "V",
    other: "V",
  },
  sync: {
    id: "sync",
    label: "Sincronizar desde Hugging Face",
    category: "general",
    mac: "R",
    other: "R",
  },
  lock: {
    id: "lock",
    label: "Bloquear bóveda",
    category: "general",
    mac: "⇧L",
    other: "Shift+L",
  },
  help: {
    id: "help",
    label: "Mostrar atajos de teclado",
    category: "general",
    mac: "?",
    other: "?",
  },
} as const satisfies Record<string, ShortcutDef>;

export type ExplorerShortcutKey = keyof typeof EXPLORER_SHORTCUTS;

export function formatShortcut(key: ExplorerShortcutKey, isMac: boolean): string {
  const def = EXPLORER_SHORTCUTS[key];
  return isMac ? def.mac : def.other;
}
