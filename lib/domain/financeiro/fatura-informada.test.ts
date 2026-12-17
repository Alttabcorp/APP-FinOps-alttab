import { describe, expect, it } from "vitest";
import { aplicarFaturaInformada, conciliarFatura } from "./fatura-informada";
import type { ResultadoMes } from "./tipos";

describe("conciliarFatura", () => {
  it("sem valor informado, a fatura é a soma cadastrada", () => {
    expect(conciliarFatura(100, null)).toEqual({
      cadastrada: 100,
      final: 100,
      esquecido: 0,
      ajustada: false,
    });
  });

  it("mostra o que faltou cadastrar quando a fatura real é maior", () => {
    expect(conciliarFatura(100, 200)).toMatchObject({
      cadastrada: 100,
      final: 200,
      esquecido: 100,
      ajustada: true,
    });
  });

  it("mostra o que foi cadastrado a mais quando a fatura real é menor", () => {
    expect(conciliarFatura(200, 150).esquecido).toBe(-50);
  });
});

describe("aplicarFaturaInformada", () => {
  it("aumenta o gasto e reduz a sobra pela diferença", () => {
    const base = {
      resumo: { ganhou: 1000, gasto: 400, sobrou: 600 },
      despesasVariaveis: { cartao: { fatura: 100, real: 100 } },
    } as ResultadoMes;

    const ajustado = aplicarFaturaInformada(base, 200);
    expect(ajustado.resumo).toEqual({ ganhou: 1000, gasto: 500, sobrou: 500 });
    expect(ajustado.despesasVariaveis.cartao.fatura).toBe(200);
  });
});
