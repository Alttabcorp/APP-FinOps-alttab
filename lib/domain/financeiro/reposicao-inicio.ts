import { ROTULOS_FINALIDADE, type FinalidadeConta } from "./conta";
import { parcelaDevolucao, type EmprestimoMetaEntrada } from "./emprestimo-meta";

export type EmprestimoParaInicio = EmprestimoMetaEntrada & {
  id: string;
  /** Nome da conta (ex.: Viagem). */
  contaNome?: string | null;
  contaFinalidade?: FinalidadeConta | null;
};

export type LinhaReposicaoInicio = {
  id: string;
  nome: string;
  valor: number;
  feito: boolean;
  /** Caixinha de origem do saque (poupança, reserva, viagem…). */
  caixinha: string;
};

/** Rótulo da caixinha na home: meta usa o nome (Viagem); demais usam a finalidade. */
export const rotuloCaixinhaReposicao = (
  finalidade?: FinalidadeConta | null,
  contaNome?: string | null,
): string => {
  const nome = contaNome?.trim() || "";
  if (finalidade === "META") return nome || ROTULOS_FINALIDADE.META;
  if (finalidade === "EMPRESA") return "Caixa da empresa";
  if (finalidade && ROTULOS_FINALIDADE[finalidade]) return ROTULOS_FINALIDADE[finalidade];
  return nome || "caixinha";
};

const TEM = (valor: number) => Math.abs(valor) >= 0.005;

/** Prefixo estável na descrição da Transacao REPOSICAO para achar/desfazer. */
export const descricaoReposicao = (nome: string, emprestimoId: string) =>
  `Reposição: ${nome.trim() || "Sem nome"} [#${emprestimoId}]`.slice(0, 160);

export const emprestimoIdDaDescricaoReposicao = (descricao: string): string | null => {
  const match = /\[#([^\]]+)\]\s*$/.exec(descricao);
  return match?.[1] ?? null;
};

/**
 * Linhas do checklist da home: parcela ainda devida no mês,
 * ou já refeita nesta competência (fica marcada até o mês virar).
 */
export const montarLinhasReposicaoInicio = (
  emprestimos: EmprestimoParaInicio[],
  competencia: string,
  reporNoMes: Record<string, number> = {},
): LinhaReposicaoInicio[] => {
  const linhas: LinhaReposicaoInicio[] = [];
  for (const emprestimo of emprestimos) {
    const parcela = parcelaDevolucao(emprestimo, competencia);
    const repor = Number(reporNoMes[emprestimo.id]) || 0;
    if (!TEM(parcela) && !TEM(repor)) continue;
    const feito = !TEM(parcela) && TEM(repor);
    linhas.push({
      id: emprestimo.id,
      nome: emprestimo.nome.trim() || "Sem nome",
      valor: TEM(parcela) ? parcela : repor,
      feito,
      caixinha: rotuloCaixinhaReposicao(emprestimo.contaFinalidade, emprestimo.contaNome),
    });
  }
  return linhas;
};
