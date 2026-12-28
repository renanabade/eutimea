import "./DoneItem.css";
// src/components/DoneItem.tsx — uma linha riscável (padrão .eut-item). NÃO guarda "done" próprio:
// recebe o estado por prop (derivado das chaves do servidor) e delega o toggle (CONTRACTS §1).
// Visual: check circular na cor da fonte/categoria; riscado por atributo data-done (DoneItem.css).
// Acessível: checkbox nativo escondido (foco/teclado) + visual desenhado.

interface DoneItemProps {
  title: string; // dado do usuário — renderizado verbatim, nunca via t() (CONTRACTS §8)
  done: boolean;
  onToggle: () => void;
  color?: string; // cor da fonte/categoria (--cat-color); default = cor do texto
}

export function DoneItem({ title, done, onToggle, color }: DoneItemProps) {
  return (
    <label className="eut-source-item eut-item" data-done={done ? "1" : "0"}>
      <input type="checkbox" className="eut-check-input" checked={done} onChange={onToggle} />
      <span className="eut-check" aria-hidden="true" style={color ? { color } : undefined}>
        <span className="eut-mark">✓</span>
      </span>
      <span className="eut-label">{title}</span>
    </label>
  );
}
