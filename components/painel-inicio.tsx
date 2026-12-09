"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  desfazerReposicaoCompetenciaAction,
  devolverEmprestimoMetaAction,
} from "@/app/actions/emprestimo-meta";
import { BotaoEntrada } from "@/components/botao-entrada";
import { BotaoFlutuante } from "@/components/botao-flutuante";
import { ModalConfirmarReposicao } from "@/components/modal-confirmar-reposicao";
import { ModalMeioPagamentoConta } from "@/components/modal-meio-pagamento-conta";
import { marcarDepositoAction, salvarMesAction } from "@/app/actions/mes";
import { ehContaRecorrente } from "@/lib/application/checklist";
import type { ItemDTO, MesDTO } from "@/lib/application/mes-mapper";
import type { LinhaReposicaoInicio } from "@/lib/domain/financeiro/reposicao-inicio";
import { avancarCompetencia, formatarCompetencia } from "@/lib/domain/financeiro/competencia";
import {
  ROTULOS_MEIO_PAGAMENTO_CONTA,
  type MeioPagamentoConta,
} from "@/lib/domain/financeiro/meio-pagamento-conta";
import type { CampoDeposito } from "@/lib/domain/financeiro/transferencia";
import { formatarMoeda, formatarPercentual } from "@/lib/formatacao";

type AporteInicio = {
  campo: CampoDeposito;
  rotulo: string;
  valor: number;
};

type Props = {
  competencia: string;
  mes: MesDTO;
  ganhou: number;
  gasto: number;
  gastoContas: number;
  sobrou: number;
  tetoCartao: number;
  faturaCartao: number;
  poupancaSugerida: number;
  contas: { id: string; nome: string }[];
  reposicoes: LinhaReposicaoInicio[];
  aportes: AporteInicio[];
  meta: { nome: string; saldo: number; objetivo: number };
};

type LinhaConta = {
  tipo: "conta";
  id: string;
  indice: number;
  rotulo: string;
  valor: number;
  feito: boolean;
  meioPagamento: MeioPagamentoConta | null;
};

type LinhaReposicao = {
  tipo: "reposicao";
  id: string;
  rotulo: string;
  valor: number;
  feito: boolean;
  caixinha: string;
};

type LinhaAporte = {
  tipo: "aporte";
  id: string;
  campo: CampoDeposito;
  rotulo: string;
  valor: number;
  feito: boolean;
};

type LinhaCartao = {
  tipo: "cartao";
  id: string;
  rotulo: string;
  valor: number;
  feito: boolean;
};

type Linha = LinhaConta | LinhaReposicao | LinhaAporte | LinhaCartao;

const TEM = (valor: number) => Math.abs(valor) >= 0.005;

export function PainelInicio({
  competencia,
  mes: mesInicial,
  ganhou,
  gasto,
  gastoContas,
  sobrou,
  tetoCartao,
  faturaCartao,
  poupancaSugerida,
  contas: caixinhas,
  reposicoes: reposicoesIniciais,
  aportes,
  meta,
}: Props) {
  const router = useRouter();
  const [mes, setMes] = useState(mesInicial);
  const [reposicoes, setReposicoes] = useState(reposicoesIniciais);
  // Sincroniza com o servidor: ao trocar de mês ou recarregar os dados, descarta o estado local antigo.
  const [mesRecebido, setMesRecebido] = useState(mesInicial);
  const [reposicoesRecebidas, setReposicoesRecebidas] = useState(reposicoesIniciais);
  if (mesRecebido !== mesInicial) {
    setMesRecebido(mesInicial);
    setMes(mesInicial);
  }
  if (reposicoesRecebidas !== reposicoesIniciais) {
    setReposicoesRecebidas(reposicoesIniciais);
    setReposicoes(reposicoesIniciais);
  }
  const [erro, setErro] = useState("");
  const [pendentePagamento, setPendentePagamento] = useState<LinhaConta | null>(null);
  const [pendenteReposicao, setPendenteReposicao] = useState<LinhaReposicao | null>(null);
  const [, startTransition] = useTransition();

  const linhasConta: LinhaConta[] = mes.itens
    .map((item, indice) => ({ item, indice }))
    .filter(({ item }) => ehContaRecorrente(item.tipo) && TEM(item.valor))
    .map(({ item, indice }) => ({
      tipo: "conta" as const,
      id: `item:${indice}`,
      indice,
      rotulo: item.nome || "Sem nome",
      valor: item.valor,
      feito: item.pago,
      meioPagamento: (item.meioPagamento ?? null) as MeioPagamentoConta | null,
    }));

  const linhasReposicao: LinhaReposicao[] = reposicoes.map((linha) => ({
    tipo: "reposicao" as const,
    id: `reposicao:${linha.id}`,
    rotulo: `Repor: ${linha.nome}`,
    valor: linha.valor,
    feito: linha.feito,
    caixinha: linha.caixinha,
  }));

  const linhasAporte: LinhaAporte[] = aportes
    .filter((item) => TEM(item.valor))
    .map((item) => ({
      tipo: "aporte" as const,
      id: `aporte:${item.campo}`,
      campo: item.campo,
      rotulo: item.rotulo,
      valor: item.valor,
      feito: Boolean(mes.depositos[item.campo]),
    }));

  const linhasCartao: LinhaCartao[] = TEM(faturaCartao)
    ? [
        {
          tipo: "cartao",
          id: "cartao",
          rotulo: "Fatura do cartão",
          valor: faturaCartao,
          feito: Boolean(mes.depositos.cartao),
        },
      ]
    : [];

  const linhas: Linha[] = [...linhasReposicao, ...linhasConta, ...linhasCartao, ...linhasAporte];
  const feitos = linhas.filter((linha) => linha.feito).length;

  const gravarItem = (indice: number, patch: Partial<ItemDTO>) => {
    if (mes.fechado) return;
    setErro("");
    const anterior = mes;
    const proximo = {
      ...mes,
      itens: mes.itens.map((item, i) => (i === indice ? { ...item, ...patch } : item)),
    };
    setMes(proximo);
    startTransition(async () => {
      const resposta = await salvarMesAction(proximo);
      if (!resposta.ok) {
        setMes(anterior);
        setErro(resposta.erro);
      }
    });
  };

  const alternarDeposito = (campo: CampoDeposito | "cartao", feito: boolean) => {
    if (mes.fechado) return;
    setErro("");
    const anterior = mes;
    setMes({ ...mes, depositos: { ...mes.depositos, [campo]: feito } });
    startTransition(async () => {
      const resposta = await marcarDepositoAction(competencia, campo, feito);
      if (!resposta.ok) {
        setMes(anterior);
        setErro(resposta.erro);
        return;
      }
      router.refresh();
    });
  };

  const pedirOuDesmarcar = (linha: Linha, feito: boolean) => {
    if (mes.fechado) return;
    if (linha.tipo === "reposicao") {
      if (feito) {
        setPendenteReposicao(linha);
        return;
      }
      desmarcarReposicao(linha);
      return;
    }
    if (linha.tipo === "aporte") {
      alternarDeposito(linha.campo, feito);
      return;
    }
    if (linha.tipo === "cartao") {
      alternarDeposito("cartao", feito);
      return;
    }
    if (feito) {
      setPendentePagamento(linha);
      return;
    }
    gravarItem(linha.indice, { pago: false, meioPagamento: null });
  };

  const confirmarPagamento = (meio: MeioPagamentoConta) => {
    if (!pendentePagamento) return;
    const indice = pendentePagamento.indice;
    setPendentePagamento(null);
    gravarItem(indice, { pago: true, meioPagamento: meio });
  };

  const confirmarReposicao = () => {
    if (!pendenteReposicao || mes.fechado) return;
    const alvo = pendenteReposicao;
    const emprestimoId = alvo.id.replace(/^reposicao:/, "");
    setPendenteReposicao(null);
    setErro("");
    const anterior = reposicoes;
    setReposicoes(
      reposicoes.map((linha) =>
        linha.id === emprestimoId ? { ...linha, feito: true, valor: alvo.valor } : linha,
      ),
    );
    startTransition(async () => {
      const resposta = await devolverEmprestimoMetaAction({
        id: emprestimoId,
        valor: alvo.valor,
        competencia,
      });
      if (!resposta.ok) {
        setReposicoes(anterior);
        setErro(resposta.erro);
        return;
      }
      router.refresh();
    });
  };

  const desmarcarReposicao = (linha: LinhaReposicao) => {
    if (mes.fechado) return;
    const emprestimoId = linha.id.replace(/^reposicao:/, "");
    setErro("");
    const anterior = reposicoes;
    setReposicoes(
      reposicoes.map((item) => (item.id === emprestimoId ? { ...item, feito: false } : item)),
    );
    startTransition(async () => {
      const resposta = await desfazerReposicaoCompetenciaAction({
        id: emprestimoId,
        competencia,
      });
      if (!resposta.ok) {
        setReposicoes(anterior);
        setErro(resposta.erro);
        return;
      }
      router.refresh();
    });
  };

  const pctMeta = meta.objetivo > 0 ? Math.min(100, Math.max(0, (meta.saldo / meta.objetivo) * 100)) : 0;
  const estouro = faturaCartao > tetoCartao + 0.005;
  const pctCartao = tetoCartao > 0 ? Math.min(100, (faturaCartao / tetoCartao) * 100) : faturaCartao > 0 ? 100 : 0;

  return (
    <article className="mx-auto max-w-[72rem] px-4 py-6 pb-28 lg:px-8 lg:py-8 lg:pb-16">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="titulo">{formatarCompetencia(competencia)}</h1>
          <p className="mt-2 text-sm text-mute">
            {mes.fechado ? "Mês fechado (somente leitura)." : "Resumo do mês e o que falta pagar."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link className="btn" href={`/?mes=${avancarCompetencia(competencia, -1)}`} aria-label="Mês anterior">
            ‹
          </Link>
          <Link className="btn" href={`/?mes=${avancarCompetencia(competencia, 1)}`} aria-label="Próximo mês">
            ›
          </Link>
          <Link className="btn" href="/transacoes">
            Transações
          </Link>
        </div>
      </header>

      <section className="resumo-faixa mt-5" aria-label="Resumo do mês">
        <Link
          href={`/ganhos?mes=${competencia}`}
          className="resumo-celula is-principal text-inherit no-underline"
          aria-label="Ver e adicionar os ganhos do mês"
        >
          <p className="kpi-rotulo">Ganhou no mês</p>
          <p className="amount resumo-valor text-inflow">{formatarMoeda(ganhou)}</p>
          <p className={`text-xs ${sobrou >= 0 ? "text-inflow" : "text-outflow"}`}>
            Sobra prevista {formatarMoeda(sobrou)}
          </p>
          <p className="mt-1 text-xs text-mute">Ver e adicionar entradas →</p>
        </Link>
        <Link
          href={`/despesas?mes=${competencia}`}
          className="resumo-celula text-inherit no-underline"
          aria-label="Ver e adicionar os gastos do mês"
        >
          <p className="kpi-rotulo">Gasto do mês</p>
          <p className="money resumo-valor-sm text-outflow">{formatarMoeda(gasto)}</p>
          <p className="text-xs text-mute">Contas {formatarMoeda(gastoContas)} + cartão + aportes</p>
          <p className="mt-1 text-xs text-mute">Ver e adicionar gastos →</p>
        </Link>
        <Link
          href={`/cartao?mes=${competencia}`}
          className="resumo-celula text-inherit no-underline"
          aria-label="Ver o cartão do mês"
        >
          <p className="kpi-rotulo">Teto do cartão</p>
          <p className="money resumo-valor-sm">{formatarMoeda(tetoCartao)}</p>
          <p className="text-xs text-mute">Só renda que se repete</p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line/70" aria-hidden="true">
            <div className={`h-1.5 ${estouro ? "bg-outflow" : "bg-inflow"}`} style={{ width: `${pctCartao}%` }} />
          </div>
          <p className={`mt-1 text-xs ${estouro ? "text-outflow" : "text-mute"}`}>
            Fatura {formatarMoeda(faturaCartao)}
            {estouro ? " · passou do teto" : ""}
          </p>
          <p className="mt-1 text-xs text-mute">Ver o cartão →</p>
        </Link>
        <div className="resumo-celula">
          <p className="kpi-rotulo">Sugestão para poupança</p>
          <p className="money resumo-valor-sm">{formatarMoeda(poupancaSugerida)}</p>
          <p className="text-xs text-mute">10% do saldo + rendimento</p>
        </div>
      </section>

      <Link
        href="/objetivos"
        className="panel panel-accent mt-6 block p-5 text-inherit no-underline"
        aria-label="Ver todos os objetivos"
      >
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Objetivo de {formatarMoeda(meta.objetivo)}</h2>
          <p className="money text-sm">
            {formatarMoeda(meta.saldo)} <span className="text-mute">de {formatarMoeda(meta.objetivo)}</span>
          </p>
        </header>
        <div
          className="barra-meta is-grande mt-3"
          role="progressbar"
          aria-label={`Progresso do objetivo: ${formatarPercentual(pctMeta)}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pctMeta)}
        >
          <div className={`barra-meta-fill ${pctMeta >= 100 ? "is-completa" : ""}`} style={{ width: `${pctMeta}%` }} />
        </div>
        <p className="mt-2 flex justify-between text-sm">
          <span className="money font-medium">{formatarPercentual(pctMeta)}</span>
          <span className="text-mute">
            {meta.saldo >= meta.objetivo ? "Objetivo atingido" : `faltam ${formatarMoeda(meta.objetivo - meta.saldo)}`}
          </span>
        </p>
        <p className="mt-2 text-xs text-mute">Ver todos os objetivos →</p>
      </Link>

      <section className="panel mt-6 p-5" aria-label="Checklist do mês">
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">O que já foi pago</h2>
          <div className="flex items-center gap-3">
            <p className="text-sm text-mute">
              {feitos} de {linhas.length}
            </p>
            <BotaoEntrada contas={caixinhas} rotulo="Entrada extra" />
          </div>
        </header>
        <p className="mt-1 text-xs text-mute">
          Contas, fatura do cartão, depósitos nas caixinhas e reposição de saques. Reposição sai só do
          dinheiro (não cartão / não vale).
        </p>
        {erro ? (
          <p className="mt-2 text-sm text-outflow" role="alert">
            {erro}
          </p>
        ) : null}
        {linhas.length === 0 ? (
          <p className="mt-4 text-sm text-mute">
            Nada a marcar neste mês. Cadastre contas em Gastos, ajuste aportes ou retire de uma caixinha em
            Objetivos.
          </p>
        ) : (
          <ul className="mt-4">
            {linhas.map((linha) => {
              const id = `inicio-${linha.id}`;
              return (
                <li key={linha.id} className="border-b border-line last:border-b-0">
                  <label
                    htmlFor={id}
                    className={`flex items-center gap-3 py-3 ${mes.fechado ? "" : "cursor-pointer"} ${
                      linha.feito ? "text-mute" : ""
                    }`}
                  >
                    <input
                      id={id}
                      className="checkbox-pago shrink-0"
                      type="checkbox"
                      checked={linha.feito}
                      disabled={mes.fechado}
                      onChange={(evento) => pedirOuDesmarcar(linha, evento.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate ${linha.feito ? "line-through" : ""}`}>{linha.rotulo}</span>
                      {linha.tipo === "reposicao" ? (
                        <span className="block text-xs text-mute">
                          Dinheiro · {linha.caixinha}
                        </span>
                      ) : null}
                      {linha.tipo === "aporte" ? (
                        <span className="block text-xs text-mute">Depositar na caixinha</span>
                      ) : null}
                      {linha.tipo === "cartao" ? (
                        <span className="block text-xs text-mute">Marcar fatura paga</span>
                      ) : null}
                      {linha.tipo === "conta" && linha.feito && linha.meioPagamento ? (
                        <span className="block text-xs text-mute">
                          {ROTULOS_MEIO_PAGAMENTO_CONTA[linha.meioPagamento]}
                        </span>
                      ) : null}
                    </span>
                    <span className="money shrink-0 text-sm">{formatarMoeda(linha.valor)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ModalMeioPagamentoConta
        aberto={pendentePagamento != null}
        nome={pendentePagamento?.rotulo ?? ""}
        valor={pendentePagamento?.valor ?? 0}
        onConfirmar={confirmarPagamento}
        onCancelar={() => setPendentePagamento(null)}
      />

      <ModalConfirmarReposicao
        aberto={pendenteReposicao != null}
        nome={pendenteReposicao?.rotulo ?? ""}
        valor={pendenteReposicao?.valor ?? 0}
        caixinha={pendenteReposicao?.caixinha ?? ""}
        onConfirmar={confirmarReposicao}
        onCancelar={() => setPendenteReposicao(null)}
      />

      {mes.fechado ? null : (
        <BotaoFlutuante
          rotulo="Adicionar gasto"
          acoes={[
            {
              rotulo: "Feira",
              onClick: () => router.push(`/despesas?mes=${competencia}&add=feira`),
            },
            {
              rotulo: "Gasolina",
              onClick: () => router.push(`/despesas?mes=${competencia}&add=gasolina`),
            },
          ]}
        />
      )}
    </article>
  );
}
