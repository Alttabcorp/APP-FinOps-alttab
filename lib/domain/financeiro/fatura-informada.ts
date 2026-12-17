import type { ResultadoMes } from "./tipos";

export type ConciliacaoFatura = {
  cadastrada: number;
  final: number;
  /** Positivo: faltou lançar. Negativo: lançou a mais que a fatura informada. */
  esquecido: number;
  ajustada: boolean;
};

const arredondar = (valor: number) => Math.round(valor * 100) / 100;

/** Fatura informada substitui a soma. Sem valor, vale o que está cadastrado. */
export const conciliarFatura = (
  cadastrada: number,
  informada: number | null | undefined,
): ConciliacaoFatura => {
  const base = arredondar(Math.max(0, Number(cadastrada) || 0));
  if (informada == null || !Number.isFinite(Number(informada))) {
    return { cadastrada: base, final: base, esquecido: 0, ajustada: false };
  }
  const final = arredondar(Math.max(0, Number(informada)));
  return { cadastrada: base, final, esquecido: arredondar(final - base), ajustada: true };
};

/** Troca a fatura usada no gasto e na sobra pelo valor conferido. */
export const aplicarFaturaInformada = (
  resultado: ResultadoMes,
  informada: number | null | undefined,
): ResultadoMes => {
  const conciliacao = conciliarFatura(resultado.despesasVariaveis.cartao.fatura, informada);
  if (!conciliacao.ajustada || Math.abs(conciliacao.esquecido) < 0.005) return resultado;
  return {
    ...resultado,
    resumo: {
      ...resultado.resumo,
      gasto: arredondar(resultado.resumo.gasto + conciliacao.esquecido),
      sobrou: arredondar(resultado.resumo.sobrou - conciliacao.esquecido),
    },
    despesasVariaveis: {
      ...resultado.despesasVariaveis,
      cartao: {
        ...resultado.despesasVariaveis.cartao,
        fatura: conciliacao.final,
        real: conciliacao.final,
      },
    },
  };
};
