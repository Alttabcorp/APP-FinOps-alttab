"use client";

import { AbasSecao } from "@/components/abas-secao";
import { BotaoFlutuante } from "@/components/botao-flutuante";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { excluirCompraCartaoAction } from "@/app/actions/cartao";
import {
  adicionarLancamentoAction,
  removerLancamentoAction,
  salvarDiaFechamentoAction,
  salvarDiaPagamentoAction,
} from "@/app/actions/lancamento";
import { marcarDepositoAction, salvarFaturaInformadaAction } from "@/app/actions/mes";
import { CampoTexto } from "@/components/campo";
import { CampoMoeda } from "@/components/campo-moeda";
import { CampoPassos } from "@/components/campo-passos";
import { Modal } from "@/components/modal";
import { PainelCartao } from "@/components/painel-cartao";
import type { CompraCartaoDTO, RecorrenteCartaoDTO } from "@/lib/application/cartao-mapper";
import type { LancamentoDTO } from "@/lib/application/lancamento-service";
import type { MesDTO } from "@/lib/application/mes-mapper";
import { avulsosCompraDoMes, parcelasDoMes, somarRecorrentes } from "@/lib/domain/financeiro/cartao";
import { conciliarFatura } from "@/lib/domain/financeiro/fatura-informada";
import { avancarCompetencia, formatarCompetencia, formatarNomeMes } from "@/lib/domain/financeiro/competencia";
import { formatarMoeda } from "@/lib/formatacao";
import { isAbaCartao, type AbaCartao } from "@/lib/ui/abas";

type Props = {
  competencia: string;
  mes: MesDTO;
  teto: number;
  compras: CompraCartaoDTO[];
  recorrentes: RecorrenteCartaoDTO[];
  lancamentos: LancamentoDTO[];
  faturaHoje: string;
  diaFechamento: number;
  diaPagamento: number;
  /** Compras já lançadas na fatura que está aberta agora (quando você está vendo outro mês). */
  avulsosFaturaAberta?: { id: string; descricao: string; valor: number }[];
  abaInicial?: AbaCartao;
};

type Cadastro = "compra" | "fixo" | "tudo" | null;

const formatarDia = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(iso));

export function PainelCartaoPagina({
  competencia,
  mes,
  teto,
  compras,
  recorrentes,
  lancamentos,
  faturaHoje,
  diaFechamento,
  diaPagamento,
  avulsosFaturaAberta = [],
  abaInicial = "avulsos",
}: Props) {
  const router = useRouter();
  const [pendente, startTransition] = useTransition();
  const [aba, setAba] = useState<AbaCartao>(abaInicial);
  const [cadastro, setCadastro] = useState<Cadastro>(null);
  const [avulsoAberto, setAvulsoAberto] = useState(false);
  const [valor, setValor] = useState(0);
  const [descricao, setDescricao] = useState("");
  const [fechamento, setFechamento] = useState(diaFechamento);
  const [pagamento, setPagamento] = useState(diaPagamento);
  const [erro, setErro] = useState("");
  const [status, setStatus] = useState("");
  const [ajustarAberto, setAjustarAberto] = useState(false);
  const [faturaRascunho, setFaturaRascunho] = useState(0);

  useEffect(() => setAba(abaInicial), [abaInicial]);

  const irParaAba = (id: string) => {
    const proxima: AbaCartao = isAbaCartao(id) ? id : "avulsos";
    setAba(proxima);
    const params = new URLSearchParams();
    params.set("mes", competencia);
    if (proxima !== "avulsos") params.set("aba", proxima);
    router.replace(`/cartao?${params.toString()}`, { scroll: false });
  };

  const fechado = mes.fechado;
  const faturaAbertaEmOutroMes = faturaHoje !== competencia;
  const totalFaturaAberta = avulsosFaturaAberta.reduce((acc, item) => acc + item.valor, 0);
  const parcelas = parcelasDoMes(compras, competencia);
  const avulsosCompra = avulsosCompraDoMes(compras, competencia);
  const totalParcelas = parcelas.reduce((acc, parcela) => acc + parcela.valor, 0);
  const totalAvulsosCompra = avulsosCompra.reduce((acc, item) => acc + item.valor, 0);
  const totalAvulsos = mes.cartaoReal + totalAvulsosCompra;
  const totalFixos = somarRecorrentes(recorrentes);
  const faturaCadastrada = totalParcelas + totalFixos + totalAvulsos;
  const conciliacao = conciliarFatura(faturaCadastrada, mes.faturaInformada);
  const fatura = conciliacao.final;
  const previa = conciliarFatura(faturaCadastrada, faturaRascunho);
  const estoura = teto > 0 ? fatura > teto + 0.005 : fatura > 0.005;
  const percentual = teto > 0 ? Math.min(100, (fatura / teto) * 100) : fatura > 0 ? 100 : 0;
  const pago = Boolean(mes.depositos?.cartao);

  const somar = () => {
    setErro("");
    startTransition(async () => {
      const resposta = await adicionarLancamentoAction({ competencia, categoria: "cartao", valor, descricao });
      if (resposta.ok) {
        setStatus(`${formatarMoeda(valor)} somados na fatura de ${formatarNomeMes(resposta.competencia ?? competencia)}.`);
        setValor(0);
        setDescricao("");
        router.refresh();
      } else setErro(resposta.erro);
    });
  };

  const remover = (id: string) => {
    startTransition(async () => {
      const resposta = await removerLancamentoAction(id);
      if (resposta.ok) router.refresh();
      else setErro(resposta.erro);
    });
  };

  const removerCompra1x = (id: string) => {
    startTransition(async () => {
      const resposta = await excluirCompraCartaoAction(id);
      if (resposta.ok) router.refresh();
      else setErro(resposta.erro);
    });
  };

  const mudarFechamento = (dia: number) => {
    setFechamento(dia);
    startTransition(async () => {
      const resposta = await salvarDiaFechamentoAction(dia);
      if (resposta.ok) {
        setStatus(`Fatura fecha no dia ${dia}.`);
        router.refresh();
      } else setErro(resposta.erro);
    });
  };

  const mudarPagamento = (dia: number) => {
    setPagamento(dia);
    startTransition(async () => {
      const resposta = await salvarDiaPagamentoAction(dia);
      if (resposta.ok) {
        setStatus(`Fatura vence no dia ${dia}.`);
        router.refresh();
      } else setErro(resposta.erro);
    });
  };

  const abrirAjuste = () => {
    setErro("");
    setFaturaRascunho(fatura);
    setAjustarAberto(true);
  };

  const salvarFatura = () => {
    setErro("");
    startTransition(async () => {
      const resposta = await salvarFaturaInformadaAction(competencia, faturaRascunho);
      if (!resposta.ok) {
        setErro(resposta.erro);
        return;
      }
      setAjustarAberto(false);
      setStatus("Valor da fatura atualizado.");
      router.refresh();
    });
  };

  const limparFatura = () => {
    setErro("");
    startTransition(async () => {
      const resposta = await salvarFaturaInformadaAction(competencia, null);
      if (!resposta.ok) {
        setErro(resposta.erro);
        return;
      }
      setAjustarAberto(false);
      setStatus("A fatura voltou para a soma dos lançamentos.");
      router.refresh();
    });
  };

  const marcarPago = (marcado: boolean) => {
    startTransition(async () => {
      const resposta = await marcarDepositoAction(competencia, "cartao", marcado);
      if (resposta.ok) router.refresh();
      else setErro(resposta.erro);
    });
  };

  const caixa = (titulo: string, nota: string, total: number, acao: React.ReactNode, corpo: React.ReactNode) => (
    <section className="caixa" aria-label={titulo}>
      <header className="caixa-topo">
        <div className="min-w-0 flex-1">
          <h2 className="caixa-titulo">{titulo}</h2>
          <p className="caixa-funcao">{nota}</p>
        </div>
        <p className="money shrink-0 text-lg font-semibold text-outflow">{formatarMoeda(total)}</p>
      </header>
      <div className="caixa-corpo">
        {corpo}
        {acao}
      </div>
    </section>
  );

  const linhaSimples = (chave: string, nome: string, detalhe: string | null, total: number) => (
    <li key={chave} className="ganho-linha">
      <span className="min-w-0 flex-1">
        <span className="block truncate">{nome}</span>
        {detalhe ? <span className="block text-xs text-mute">{detalhe}</span> : null}
      </span>
      <span className="money shrink-0 text-sm">{formatarMoeda(total)}</span>
    </li>
  );

  return (
    <article className="mx-auto max-w-[72rem] px-4 py-6 pb-28 lg:px-8 lg:py-8 lg:pb-16">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="titulo">Cartão de {formatarCompetencia(competencia)}</h1>
          <p className="mt-2 max-w-[60ch] text-sm text-mute">
            {fechado
              ? "Mês fechado (somente leitura)."
              : `Fecha dia ${diaFechamento} · paga dia ${diaPagamento} de ${formatarNomeMes(competencia)}. Depois do fechamento, compras já entram na fatura seguinte.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link className="btn" href={`/cartao?mes=${avancarCompetencia(competencia, -1)}`} aria-label="Mês anterior">
            ‹
          </Link>
          <Link className="btn" href={`/cartao?mes=${avancarCompetencia(competencia, 1)}`} aria-label="Próximo mês">
            ›
          </Link>
          {fechado ? null : (
            <button
              type="button"
              className="btn-primary novo-topo"
              onClick={() => {
                irParaAba("avulsos");
                setErro("");
                setAvulsoAberto(true);
              }}
            >
              Nova compra
            </button>
          )}
          <Link className="btn" href={`/?mes=${competencia}`}>
            Voltar ao início
          </Link>
        </div>
      </header>

      {faturaAbertaEmOutroMes ? (
        <p className="caixa-nota mt-4" role="status">
          Compras de agora (feira no cartão, avulsos…) entram na fatura de{" "}
          <Link className="underline" href={`/cartao?mes=${faturaHoje}`}>
            {formatarNomeMes(faturaHoje)}
          </Link>
          {totalFaturaAberta > 0.005
            ? ` · já há ${formatarMoeda(totalFaturaAberta)} lançados lá`
            : ""}
          .
        </p>
      ) : (
        <p className="caixa-nota mt-4 text-mute">
          Esta é a fatura aberta: compras depois do dia {diaFechamento} do mês anterior já caem aqui.
        </p>
      )}

      <section className="resumo-faixa mt-5" aria-label="Resumo do cartão">
        <div className="resumo-celula is-principal">
          <p className="kpi-rotulo">Fatura do mês</p>
          <p className={`amount resumo-valor ${estoura ? "text-outflow" : ""}`}>{formatarMoeda(fatura)}</p>
          {conciliacao.ajustada ? (
            <p className="text-xs text-mute">
              Cadastrado {formatarMoeda(conciliacao.cadastrada)}
              {conciliacao.esquecido > 0.005
                ? ` · faltou cadastrar ${formatarMoeda(conciliacao.esquecido)}`
                : conciliacao.esquecido < -0.005
                  ? ` · cadastrou ${formatarMoeda(Math.abs(conciliacao.esquecido))} a mais`
                  : " · bate com o cadastrado"}
            </p>
          ) : (
            <p className="text-xs text-mute">Fixos + parcelas + avulso</p>
          )}
          {fechado ? null : (
            <button type="button" className="btn mt-2 text-xs" onClick={abrirAjuste}>
              Editar valor da fatura
            </button>
          )}
        </div>
        <div className="resumo-celula">
          <p className="kpi-rotulo">Teto do cartão</p>
          <p className="money resumo-valor-sm">{formatarMoeda(teto)}</p>
          <p className="text-xs text-mute">Renda estável após contas</p>
        </div>
        <div className="resumo-celula">
          <p className="kpi-rotulo">{estoura ? "Passou do teto" : "Ainda cabe"}</p>
          <p className={`money resumo-valor-sm ${estoura ? "text-outflow" : "text-inflow"}`}>
            {formatarMoeda(Math.abs(teto - fatura))}
          </p>
        </div>
      </section>

      <div className={`cartao-barra mt-3 ${estoura ? "is-estoura" : ""}`} role="progressbar" aria-label="Fatura em relação ao teto" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percentual)}>
        <div style={{ width: `${percentual}%` }} />
      </div>

      {erro && !avulsoAberto ? (
        <p className="mt-4 text-sm text-outflow" role="alert">
          {erro}
        </p>
      ) : null}

      <AbasSecao
        rotulo="Seções do cartão"
        ativa={aba}
        onChange={irParaAba}
        abas={[
          {
            id: "avulsos",
            rotulo: "Avulsos",
            painel: caixa(
              "Avulso na fatura",
              "Compra em 1x ou do dia a dia. Some cada uma ao total.",
              totalAvulsos,
              fechado ? null : (
                <button
                  type="button"
                  className="btn text-sm self-start"
                  onClick={() => {
                    setErro("");
                    setAvulsoAberto(true);
                  }}
                >
                  + Adicionar compra
                </button>
              ),
              lancamentos.length === 0 && avulsosCompra.length === 0 ? (
                <p className="text-sm text-mute">Nenhum lançamento avulso nesta fatura.</p>
              ) : (
                <ul>
                  {avulsosCompra.map((item) => (
                    <li key={item.id ?? `compra-1x-${item.nome}`} className="ganho-linha">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.nome}</span>
                        <span className="block text-xs text-mute">Compra em 1x</span>
                      </span>
                      <span className="money shrink-0 text-sm">{formatarMoeda(item.valor)}</span>
                      {fechado || !item.id ? null : (
                        <button
                          type="button"
                          className="btn text-xs"
                          disabled={pendente}
                          onClick={() => removerCompra1x(item.id as string)}
                        >
                          Remover
                        </button>
                      )}
                    </li>
                  ))}
                  {lancamentos.map((item) => (
                    <li key={item.id} className="ganho-linha">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.descricao || "Compra"}</span>
                        <span className="block text-xs text-mute">{formatarDia(item.data)}</span>
                      </span>
                      <span className="money shrink-0 text-sm">{formatarMoeda(item.valor)}</span>
                      {fechado ? null : (
                        <button type="button" className="btn text-xs" disabled={pendente} onClick={() => remover(item.id)}>
                          Remover
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ),
            ),
          },
          {
            id: "parcelas",
            rotulo: "Parcelas",
            painel: caixa(
              "Parcelas do mês",
              "Compras em 2x ou mais que caem nesta fatura.",
              totalParcelas,
              fechado ? null : (
                <button type="button" className="btn text-sm self-start" onClick={() => setCadastro("tudo")}>
                  Editar compras e fixos
                </button>
              ),
              parcelas.length === 0 ? (
                <p className="text-sm text-mute">Nenhuma parcela neste mês.</p>
              ) : (
                <ul>
                  {parcelas.map((parcela) =>
                    linhaSimples(
                      `${parcela.nome}-${parcela.atual}`,
                      parcela.nome,
                      `Parcela ${parcela.atual}/${parcela.total}`,
                      parcela.valor,
                    ),
                  )}
                </ul>
              ),
            ),
          },
          {
            id: "fixos",
            rotulo: "Fixos",
            painel: caixa(
              "Gastos fixos",
              "Academia, assinaturas… entram toda fatura.",
              totalFixos,
              fechado ? null : (
                <button type="button" className="btn text-sm self-start" onClick={() => setCadastro("fixo")}>
                  Novo gasto fixo
                </button>
              ),
              recorrentes.length === 0 ? (
                <p className="text-sm text-mute">Nenhum gasto fixo no cartão.</p>
              ) : (
                <ul>{recorrentes.map((fixo) => linhaSimples(fixo.id, fixo.nome, null, fixo.valor))}</ul>
              ),
            ),
          },
          {
            id: "pagamento",
            rotulo: "Pagamento",
            painel: (
              <section className="caixa" aria-label="Pagamento da fatura">
                <header className="caixa-topo">
                  <div className="min-w-0 flex-1">
                    <h2 className="caixa-titulo">Pagamento</h2>
                    <p className="caixa-funcao">
                      Ex.: fecha 7/nov → fatura de dezembro → paga dia {diaPagamento} de dezembro.
                    </p>
                  </div>
                </header>
                <div className="caixa-corpo">
                  <label className="cartao-pago">
                    <input
                      className="checkbox-pago"
                      type="checkbox"
                      checked={pago}
                      disabled={fechado || pendente}
                      onChange={(evento) => marcarPago(evento.target.checked)}
                    />
                    <span>Fatura paga (venc. dia {diaPagamento})</span>
                  </label>
                  <CampoPassos
                    id="cartao-fechamento-pagina"
                    label="A fatura fecha no dia"
                    value={fechamento}
                    min={1}
                    max={28}
                    onChange={mudarFechamento}
                  />
                  <CampoPassos
                    id="cartao-pagamento-pagina"
                    label="A fatura vence / é paga no dia"
                    value={pagamento}
                    min={1}
                    max={28}
                    onChange={mudarPagamento}
                  />
                </div>
              </section>
            ),
          },
        ]}
      />

      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>

      {fechado ? null : (
        <BotaoFlutuante
          rotulo="Nova compra"
          acoes={[
            {
              rotulo: "Avulsa (1x)",
              onClick: () => {
                irParaAba("avulsos");
                setErro("");
                setAvulsoAberto(true);
              },
            },
            {
              rotulo: "Parcelada (2x+)",
              onClick: () => {
                irParaAba("parcelas");
                setCadastro("compra");
              },
            },
          ]}
        />
      )}

      <Modal
        aberto={ajustarAberto}
        titulo="Valor da fatura"
        descricao="Esse é o valor final, o que aparece no início. A diferença para o cadastrado é o que faltou lançar."
        onClose={() => setAjustarAberto(false)}
      >
        <form
          className="grid gap-3"
          onSubmit={(evento) => {
            evento.preventDefault();
            salvarFatura();
          }}
        >
          <p className="text-sm text-mute">Cadastrado no app: {formatarMoeda(faturaCadastrada)}</p>
          <CampoMoeda
            id="fatura-informada"
            label="Valor da fatura"
            value={faturaRascunho}
            onChange={setFaturaRascunho}
            autoFocus
          />
          <p className="text-sm">
            {previa.esquecido > 0.005
              ? `Faltou cadastrar ${formatarMoeda(previa.esquecido)}.`
              : previa.esquecido < -0.005
                ? `Cadastrou ${formatarMoeda(Math.abs(previa.esquecido))} a mais.`
                : "Bate com o cadastrado."}
          </p>
          {erro ? (
            <p className="text-sm text-outflow" role="alert">
              {erro}
            </p>
          ) : null}
          <button type="submit" className="btn-primary" disabled={pendente}>
            {pendente ? "Salvando…" : "Usar este valor"}
          </button>
          {conciliacao.ajustada ? (
            <button type="button" className="btn" disabled={pendente} onClick={limparFatura}>
              Voltar para a soma dos lançamentos
            </button>
          ) : null}
        </form>
      </Modal>

      <Modal
        aberto={avulsoAberto}
        titulo="Compra avulsa no cartão"
        descricao="Some cada compra ao total da fatura."
        onClose={() => setAvulsoAberto(false)}
      >
        <form
          className="grid gap-3"
          onSubmit={(evento) => {
            evento.preventDefault();
            somar();
          }}
        >
          <p className="text-sm text-mute">
            {faturaHoje === competencia
              ? `A compra de hoje entra na fatura de ${formatarNomeMes(faturaHoje)}.`
              : `Pela data de hoje, a compra entra na fatura de ${formatarNomeMes(faturaHoje)}.`}
          </p>
          <CampoMoeda id="cartao-valor" label="Valor da compra" value={valor} onChange={setValor} autoFocus />
          <CampoTexto id="cartao-desc" label="Onde (opcional)" value={descricao} placeholder="Ex.: Mercado Livre" onChange={setDescricao} />
          {erro ? (
            <p className="text-sm text-outflow" role="alert">
              {erro}
            </p>
          ) : null}
          <button type="submit" className="btn-primary" disabled={pendente}>
            {pendente ? "Salvando…" : "Somar à fatura"}
          </button>
        </form>
      </Modal>

      {cadastro ? (
        <Modal
          aberto
          titulo="Compras e fixos do cartão"
          descricao="Cadastre, edite ou remova compras parceladas e gastos fixos."
          onClose={() => setCadastro(null)}
          largura="lg"
        >
          <PainelCartao
            key={cadastro}
            compras={compras}
            recorrentes={recorrentes}
            teto={teto}
            competenciaInicioPadrao={faturaHoje}
            abrirNovo={cadastro === "compra"}
            abrirFixo={cadastro === "fixo"}
            embutido
          />
        </Modal>
      ) : null}
    </article>
  );
}
