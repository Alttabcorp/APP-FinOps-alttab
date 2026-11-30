"use client";

import { Modal } from "@/components/modal";
import { formatarMoeda } from "@/lib/formatacao";

type Props = {
  aberto: boolean;
  nome: string;
  valor: number;
  onConfirmar: () => void;
  onCancelar: () => void;
};

export function ModalConfirmarReposicao({ aberto, nome, valor, onConfirmar, onCancelar }: Props) {
  return (
    <Modal
      aberto={aberto}
      titulo="Repor com dinheiro?"
      descricao={`${nome || "Retirada"} · ${formatarMoeda(valor)}`}
      onClose={onCancelar}
    >
      <p className="text-sm text-mute">
        Sai do dinheiro do mês (não cartão / não vale). O valor volta para a caixinha.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="btn" type="button" onClick={onCancelar}>
          Cancelar
        </button>
        <button className="btn-primary" type="button" onClick={onConfirmar}>
          Confirmar reposição
        </button>
      </div>
    </Modal>
  );
}
