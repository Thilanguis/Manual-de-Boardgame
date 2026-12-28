# Auditoria de leitura e consulta de regras

## Leitor e Drive

A abertura anterior transferia o arquivo inteiro antes da leitura. Agora o leitor e as miniaturas de expansões podem pedir blocos de 4 MiB para PDFs acima de 12 MiB com tamanho, hash e protocolo compatíveis. Respostas parciais precisam corresponder ao intervalo pedido. Arquivos legados continuam com transferência única. HTTP 200 reutiliza a resposta completa e HTTP 416 permite tentar a leitura integral.

O cache de arquivos e blocos fica na memória da sessão, com limite de 20 MiB em telas estreitas ou aparelhos com pouca memória e 48 MiB nos demais. Perder acesso ou sair da conta encerra a sessão. A busca mantém no máximo 40 páginas de texto normalizado. A renderização limita pixels por página e antecipa uma página adicional na direção da leitura quando há memória suficiente e a economia de dados está desligada.

O teste tests/pdf-timing-browser.mjs usa Chrome, um manual real de 22 páginas e transporte simulado com espera de 200 ms por requisição. A mediana de três aberturas até a primeira página desenhada caiu de 1,74 s com sete pedidos para 1,13 s com três. O arquivo integral ficou em 1,11 s na última rodada. Em tela de 390 px, a mediana da versão ajustada foi 1,05 s. O teste não simula o processador de um celular nem a banda do Drive.

O leitor pede o início e o final em paralelo quando a economia de dados está desligada e agrupa as últimas faixas. A primeira página passou a solicitar 17.548.514 de 25.937.122 bytes, contra 13.354.210 na versão de sete pedidos. A troca reduz esperas e aumenta o volume inicial. A segunda página levou cerca de 0,3 s nos dois modos. O ganho depende do arquivo e da conexão.

Um teste de troca de PDF excedeu 30 segundos. A abertura do próximo documento passou a ocorrer sem aguardar o encerramento do anterior e o teste passou na repetição.

## Bomb Busters no computador

O manual de oito páginas tem 42,9 MB. A primeira página exigiu nove pedidos no modo progressivo e uma mediana de 7,44 s até o desenho completo. A versão atual prefere transferência única em arquivos de até 64 MiB com média de pelo menos 4 MiB por página. Quando a origem da capa identifica a primeira página do manual principal, o leitor mostra a imagem como prévia temporária. Para páginas renderizadas, o cache de sessão separado limita os canvases a quatro milhões de pixels no computador e 1,5 milhão nos aparelhos menores. A chave inclui o hash, documento, página e resolução.

No último ensaio com o PDF e a capa locais, espera simulada de 200 ms e Chrome, a prévia apareceu em 264 ms, a página completa em 6.068 ms e a reabertura em 137 ms sem nova transferência. A prévia não oferece a camada de texto. Os números não medem a conexão com o Drive real.

Em computadores compatíveis, a ficha inicia a preparação do manual denso após 500 ms. Isso pode transferir o PDF mesmo sem abrir o leitor. A preparação expira em 30 segundos e é cancelada ao fechar a ficha, trocar a edição ou perder acesso. O leitor aproveita o desenho da página salva quando a versão e a resolução coincidem.

Em ensaios individuais com o mesmo transporte simulado, a página completa levou 6,70 s após o clique sem antecipação, 3,70 s com 3 s de antecipação e 29 ms com 7,8 s de antecipação. Cada ensaio usou uma transferência. A preparação desloca parte da espera para antes do clique.

Em localhost, a mensagem [Acervo PDF] no console registra tempos acumulados em milissegundos. A diferença entre paginaVisivel e inicioDaPagina inclui pedidos adicionais em modo progressivo. O diagnóstico não registra nomes de documentos, URLs, IDs ou tokens.

## Conta

Favoritos e progresso ficam em users/{uid}/libraryState, com documentos separados por jogo e por PDF adicional. A primeira sincronização importa preferências locais ausentes. O favorito remoto prevalece inclusive quando removido. Para a leitura, o aplicativo compara o horário da última leitura informado pelo aparelho. Relógios divergentes podem afetar essa comparação. Ocultar um item recente continua sendo uma escolha local. A sincronização adiciona leituras e gravações ao Firestore.

O emulador verificou leitura e gravação por clientes da mesma conta, isolamento entre contas, recusa de dados indevidos e bloqueio de perfis pendentes. Falta validar a experiência em dois aparelhos reais.

## Gemini

A conversa do leitor usa a página atual e até 600 caracteres selecionados em uma página. A seleção fica separada da pergunta enviada à pesquisa externa. O modelo recebe evidências dos índices dos documentos. O servidor continua verificando referências e pode recorrer à pesquisa externa se faltar informação. A seleção de expansões delimita as fontes, o histórico e o cache privado de respostas completas. O destaque procura o início da citação na camada de texto do PDF. OCR, colunas e diferenças de diagramação podem impedir o destaque.

Os testes usam respostas simuladas. Conferir com o provedor real uma pergunta sobre uma exceção de expansão, outra sobre texto selecionado e um caso sem resposta no manual. Avaliar a correção do conteúdo separadamente da validade de cada referência.

## Publicação

Publicar as regras do Firestore e o Worker com protocolo 2 antes do aplicativo e do service worker. O cliente mantém a leitura local se a sincronização falhar e recusa enviar combinações ou seleções a um Worker incompatível. O modo de partida ficou fora do escopo.
