<?php
// Arranca una aplicación Laravel (sin atender peticiones) y muestra valores de su configuración ya resuelta, con el
// entorno con que se ejecuta. El panel la usa antes de abrir la empresa de prueba con guardado para confirmar que la
// aplicación de verdad usa las bases copiadas y el correo al log, y no las reales.
// Uso: php config-laravel.php <carpeta-del-proyecto> <clave.de.config>...
// La clave especial "@storage_path" da la carpeta storage que usaría la aplicación.
// Salida: JSON { "<clave>": valor }
$dir = $argv[1] ?? '';
$claves = array_slice($argv, 2);
// Igual que herramientas/php/servidor-laravel.php, para que la sonda vea lo mismo que el servidor.
foreach (['LARAVEL_STORAGE_PATH'] as $variable) {
    $valor = getenv($variable);
    if ($valor !== false && $valor !== '') {
        $_ENV[$variable] = $_SERVER[$variable] = $valor;
    }
}
require $dir . '/vendor/autoload.php';
$app = require $dir . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$salida = [];
foreach ($claves as $clave) {
    $salida[$clave] = $clave === '@storage_path' ? storage_path() : config($clave);
}
echo json_encode($salida, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
