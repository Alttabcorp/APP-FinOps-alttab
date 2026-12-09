import { notFound } from "next/navigation";
import { PainelInicio } from "@/components/painel-inicio";
import { carregarFolha } from "@/lib/application/carregar-folha";
import { competenciaAtual, isCompetencia } from "@/lib/domain/financeiro/competencia";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ mes?: string }> };

const nomeConta = (
  contas: { finalidade: string; nome: string; recebePoupanca?: boolean }[],
  finalidade: string,
  fallback: string,
) => {
  if (finalidade === "POUPANCA") {
    const marcada = contas.find((conta) => conta.recebePoupanca);
    if (marcada) return marcada.nome;
  }
  return contas.find((conta) => conta.finalidade === finalidade)?.nome ?? fallback;
};

/** Valor a depositar na checklist: real se já definido; senão a sugestão do mês. */
const valorAporte = (par: { real: number; sugestao: number }) =>
  par.real > 0.005 ? par.real : par.sugestao;

export default async function PaginaInicial({ searchParams }: Props) {
  const { mes } = await searchParams;
  const competencia = mes && isCompetencia(mes) ? mes : competenciaAtual();
  const folha = await carregarFolha(competencia);
  if (!folha) notFound();

  const meta = folha.contas.find((conta) => conta.finalidade === "META" && conta.progresso.temMeta);
  const { resultado, dto } = folha;
  const inv = resultado.investimentos;
  const contas = folha.contas;
  const fatura =
    folha.faturaCartao + folha.cartaoFixo + dto.cartaoReal + (folha.faturaAvulsosCompra ?? 0);

  return (
    <main id="conteudo">
      <PainelInicio
        competencia={competencia}
        mes={dto}
        ganhou={resultado.resumo.ganhou}
        gasto={resultado.resumo.gasto}
        gastoContas={resultado.gastoMensal}
        sobrou={resultado.resumo.sobrou}
        tetoCartao={resultado.despesasVariaveis.cartao.teto}
        faturaCartao={fatura}
        poupancaSugerida={inv.poupanca.sugestao}
        contas={folha.contas.map((conta) => ({ id: conta.id, nome: conta.nome }))}
        reposicoes={folha.reposicoesInicio}
        aportes={[
          {
            campo: "poupanca",
            rotulo: nomeConta(contas, "POUPANCA", "Poupança"),
            valor: valorAporte(inv.poupanca),
          },
          {
            campo: "reserva",
            rotulo: nomeConta(contas, "RESERVA", "Reserva de emergência"),
            valor: valorAporte(inv.reserva),
          },
          {
            campo: "fundo",
            rotulo: nomeConta(contas, "INVESTIMENTO", "Fundo imobiliário"),
            valor: valorAporte(inv.fundo),
          },
          {
            campo: "alttab",
            rotulo: nomeConta(contas, "EMPRESA", "Empresa"),
            valor: valorAporte(inv.alttab),
          },
          {
            campo: "meta",
            rotulo: nomeConta(contas, "META", "Objetivo"),
            valor: valorAporte(inv.meta),
          },
        ]}
        meta={
          meta
            ? { nome: meta.nome, saldo: meta.saldo, objetivo: meta.progresso.meta }
            : { nome: "Objetivo", saldo: 0, objetivo: 10000 }
        }
      />
    </main>
  );
}
