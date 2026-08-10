# GlassSync NOC

Painel web de monitoramento para operacoes NOC. Monitora hosts por ping, registra incidentes, envia alertas ao Telegram e oferece topologia, mural para TV, graficos de latencia, servicos e analise operacional.

## Recursos

- Monitoramento de hosts por IP ou hostname, com confirmacao de falha e recuperacao.
- Destinos de alerta no Telegram, manutencao programada e politicas de repeticao.
- Mapas de topologia editaveis, estado visual dos links e telemetria por host.
- Mural NOC em tela cheia, com rotacao configuravel entre topologia, servicos e links.
- Saude do servidor coletor: CPU, memoria, uptime, IP publico IPv4/IPv6, operadora e testes externos.
- Persistencia local em SQLite.

## Requisitos

- Node.js 22.5 ou superior.
- Permissao para executar o comando `ping` no servidor.
- Acesso externo opcional para consultar IP publico, operadora e testar os destinos de internet.

## Executar localmente

```powershell
npm start
```

Abra [http://localhost:3034](http://localhost:3034).

Para usar outra porta, crie um arquivo `.env` baseado em `.env.example` e inicie o processo com a variavel `PORT` definida, ou execute:

```powershell
$env:PORT=8080
npm start
```

## Configuracao inicial

1. Acesse `Configuracao > Inventario e hosts` e cadastre os equipamentos.
2. Em `Configuracao > Alertas`, informe os destinos do Telegram e politicas de repeticao.
3. Em `Mapas`, crie a topologia e posicione os hosts.
4. Em `Configuracao > NOC e conectividade`, escolha o mapa do mural, os testes externos e a rotacao para TV.

Os dados operacionais sao armazenados em `data/glasssync.db`. Essa pasta esta intencionalmente ignorada pelo Git porque pode conter configuracoes do Telegram, historico e informacoes da operacao.

## Publicar no GitHub

O projeto ja esta preparado com `.gitignore`, README e exemplo de ambiente. Depois de inicializar o repositorio local, execute:

```powershell
git add .
git commit -m "Initial GlassSync NOC release"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/glasssync-noc.git
git push -u origin main
```

Nao publique os arquivos de `data/`, `.env` ou tokens do Telegram.

## Servidor de producao

Em producao, mantenha o processo com um gerenciador de servicos, como NSSM no Windows, systemd no Linux ou PM2. Garanta tambem backup regular do arquivo SQLite em `data/glasssync.db`.
