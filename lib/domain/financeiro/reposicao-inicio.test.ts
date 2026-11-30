import { describe, expect, it } from "vitest";
import { parcelaDevolucao } from "./emprestimo-meta";
import {
  descricaoReposicao,
  emprestimoIdDaDescricaoReposicao,
  montarLinhasReposicaoInicio,
  rotuloCaixinhaReposicao,
} from "./reposicao-inicio";

const quase = (obtido: number, esperado: number) => {
  expect(obtido).toBeCloseTo(esperado, 2);
};

describe("reposição na home", () => {
  const sofa = {
    id: "emp-sofa",
    nome: "Sofá",
    valorTotal: 600,
    parcelas: 3,
    competenciaInicio: "2026-10",
    pagoTotal: 0,
    contaNome: "Viagem",
    contaFinalidade: "META" as const,
  };

  it("rótulo da caixinha usa finalidade (e nome na meta)", () => {
    expect(rotuloCaixinhaReposicao("POUPANCA", "PicPay")).toBe("Poupança");
    expect(rotuloCaixinhaReposicao("RESERVA", "Nubank")).toBe("Reserva de emergência");
    expect(rotuloCaixinhaReposicao("EMPRESA", "Empresa")).toBe("Caixa da empresa");
    expect(rotuloCaixinhaReposicao("META", "Viagem")).toBe("Viagem");
  });

  it("mostra a parcela pendente e marca como feito após repor no mês", () => {
    const pendente = montarLinhasReposicaoInicio([sofa], "2026-10");
    expect(pendente).toHaveLength(1);
    expect(pendente[0]?.feito).toBe(false);
    expect(pendente[0]?.caixinha).toBe("Viagem");
    quase(pendente[0]?.valor ?? 0, 200);

    const feito = montarLinhasReposicaoInicio([{ ...sofa, pagoTotal: 200 }], "2026-10", {
      "emp-sofa": 200,
    });
    expect(feito).toHaveLength(1);
    expect(feito[0]?.feito).toBe(true);
    quase(feito[0]?.valor ?? 0, 200);
  });

  it("se não repor em M, a parcela aparece em M+1", () => {
    quase(parcelaDevolucao(sofa, "2026-10"), 200);
    quase(parcelaDevolucao(sofa, "2026-11"), 200);

    const novembro = montarLinhasReposicaoInicio([sofa], "2026-11");
    expect(novembro).toHaveLength(1);
    expect(novembro[0]?.feito).toBe(false);
    quase(novembro[0]?.valor ?? 0, 200);
  });

  it("guarda e lê o id do empréstimo na descrição da transação", () => {
    const texto = descricaoReposicao("Sofá", "emp-sofa");
    expect(texto).toContain("[#emp-sofa]");
    expect(emprestimoIdDaDescricaoReposicao(texto)).toBe("emp-sofa");
    expect(emprestimoIdDaDescricaoReposicao("Reposição: Sofá")).toBeNull();
  });
});
