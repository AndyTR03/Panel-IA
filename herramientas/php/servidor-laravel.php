<?php
// Router de "php -S" para el panel: el servidor embebido de PHP no pasa las variables de entorno a $_ENV ni a $_SERVER
// (solo a getenv), y Laravel lee LARAVEL_STORAGE_PATH de ahí. Sin esto el API de la empresa de prueba escribiría sus
// XML, PDF y ZIP en la carpeta storage real. Después sigue el router normal de Laravel (se ejecuta en public/).
foreach (['LARAVEL_STORAGE_PATH'] as $variable) {
    $valor = getenv($variable);
    if ($valor !== false && $valor !== '') {
        $_ENV[$variable] = $_SERVER[$variable] = $valor;
    }
}
return require dirname(getcwd()) . '/vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php';
