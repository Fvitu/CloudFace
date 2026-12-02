"use client";

import React from "react";
import { motion } from "motion/react";
import { Keyboard, X } from "lucide-react";
import { EXPLORER_SHORTCUTS, ShortcutDef } from "@/lib/vault/shortcuts";

interface ShortcutsModalProps {
  isMac: boolean;
  onClose: () => void;
}

const CATEGORIES: Array<{ id: ShortcutDef["category"]; title: string }> = [
  { id: "archivo", title: "Archivos y carpetas" },
  { id: "seleccion", title: "Selección" },
  { id: "navegacion", title: "Navegación" },
  { id: "general", title: "Acciones del explorador" },
];

export function ShortcutsModal({ isMac, onClose }: ShortcutsModalProps) {
  const allShortcuts: ShortcutDef[] = Object.values(EXPLORER_SHORTCUTS);

  return (
    <motion.div
      key="modal-shortcuts"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, transform: "scale(0.96)" }}
        animate={{ opacity: 1, transform: "scale(1)" }}
        exit={{ opacity: 0, transform: "scale(0.96)" }}
        transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl border border-[#23293B] bg-[#10131C] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#23293B]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center">
              <Keyboard className="w-4 h-4 text-blue-400" />
            </div>
            <div>
              <h3 className="text-base font-medium text-[#F1F5F9]">
                Atajos de teclado
              </h3>
              <p className="text-xs text-[#64748B]">
                Adaptados para {isMac ? "macOS" : "Windows / Linux"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="cf-press cf-btn p-1.5 rounded-lg text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#151926] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-6">
          {CATEGORIES.map((cat) => {
            const items = allShortcuts.filter((s) => s.category === cat.id);
            return (
              <div key={cat.id} className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                  {cat.title}
                </h4>
                <div className="space-y-1.5">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#23293B]/60 bg-[#151926]/60 px-3 py-2"
                    >
                      <span className="text-xs text-[#CBD5E1]">
                        {item.label}
                      </span>
                      <kbd className="shrink-0 rounded-md border border-[#334155] bg-[#090B10] px-2 py-0.5 font-mono text-[11px] font-medium text-[#F1F5F9]">
                        {isMac ? item.mac : item.other}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </motion.div>
    </motion.div>
  );
}
