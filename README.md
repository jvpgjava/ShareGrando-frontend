# Jayshare Frontend

Aplicação Angular standalone para criar salas sem login, transmitir tela em `/share/:code` e assistir em `/w/:code`. Angular 20 em modo strict; o SDK `livekit-client` está fixado em 2.22.3.

## Rodar localmente

1. Inicie o backend na porta 8080 e um servidor LiveKit em `ws://localhost:7880`.
2. Execute `npm install` e `npm start`.
3. Acesse `http://localhost:4200`, crie uma sala e inicie o compartilhamento.

A configuração Angular encaminha `/api` para `http://localhost:8080` pelo `proxy.conf.json`.

## Modo game

1. Para desenvolvimento, rode `mvn -B -ntp -f game-host/pom.xml clean verify` com JDK 21 ou superior e copie `game-host/target/JayshareGame.jar` para `public/JayshareGame.jar` antes do build Angular. O Jenkins empacota o JAR no Linux com o mesmo Maven usado no backend.
2. Marque **Modo game** ao criar a sala. Com Java 8 ou superior no PC Windows que transmite, baixe o app e execute `java -jar JayshareGame.jar`. Confira **Jayshare Game 5** no título da janela do auxiliar. Para jogos 3D, prefira o modo janela sem bordas.
3. No outro dispositivo, o espectador clica em **Pedir controle**. Confira com ele o identificador de seis caracteres, clique em **Passar controle** e permita a conexão local se o navegador solicitar.
4. No app atualizado, selecione a janela do jogo, clique em **Liberar controle** e volte ao jogo. No player, o convidado clica em **Capturar mouse** para controlar a mira. **Esc** solta o mouse no navegador, e **Enviar Esc ao jogo** envia a tecla ao anfitrião.
5. Para retomar, pressione **F8** ou clique em **Retomar controle**. O espectador pode clicar em **Devolver controle**. Ao trocar de janela, o app solta as teclas e pausa por até 20 segundos. Volte à janela escolhida para continuar.

O teclado usa as teclas físicas, incluindo WASD, Espaço, Shift e Ctrl, conforme o mapeamento do jogo. Atalhos do sistema, Alt, Win e F8 ficam reservados ao anfitrião ou ao navegador. Na captura de uma janela, também é possível clicar diretamente no vídeo para mover o ponteiro até uma posição. Com a tela inteira compartilhada, o mouse usa apenas o botão **Capturar mouse** e o aplicativo mantém o controle na janela autorizada. Abra o jogo sem elevação. Alguns jogos podem ignorar os eventos de entrada sintetizados pelo Windows.

O app recebe comandos em `127.0.0.1:17642` do site do Jayshare ou do Angular local na porta 4200. A janela de destino é escolhida no Windows. O app fecha o acesso ao perder a conexão e libera as teclas após 400 ms sem atualizações.

## Produção

`npm run build` gera os arquivos em `dist/jayshare/browser`. Sirva essa pasta pelo Nginx, habilite fallback para `index.html` e encaminhe `/api` para o Spring Boot. Os clientes conectam diretamente à URL LiveKit dos tokens; essa URL precisa ser pública e usar WSS em produção.

## Verificações

`npm run lint` executa o ESLint. `npm test` executa os specs unitários restantes. O serviço LiveKit usa `LIVEKIT_ROOM_FACTORY` para permitir mock determinístico da sala.
