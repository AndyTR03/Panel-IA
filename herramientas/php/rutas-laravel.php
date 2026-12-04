<?php
// Lista las rutas de un proyecto Laravel en JSON, sin ejecutar ni validar controladores (php artisan route:list
// falla si una ruta apunta a un controlador que ya no existe). Solo lee: arranca la aplicación como consola.
// Uso: php rutas-laravel.php <carpeta-del-proyecto>

$dir = $argv[1] ?? getcwd();
chdir($dir);
require $dir . '/vendor/autoload.php';
$app = require $dir . '/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$salida = [];
foreach ($app['router']->getRoutes()->getRoutes() as $ruta) {
    $accion = $ruta->getAction();
    $uso = $accion['uses'] ?? null;
    $salida[] = [
        'uri' => $ruta->uri(),
        'nombre' => $ruta->getName(),
        'metodos' => $ruta->methods(),
        'dominio' => $ruta->getDomain(),
        'accion' => is_string($uso) ? ltrim($uso, '\\') : null,
        'middleware' => array_values(array_filter($ruta->gatherMiddleware(), 'is_string')),
    ];
}
echo json_encode($salida, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
