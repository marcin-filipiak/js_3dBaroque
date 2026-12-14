/* 3dBaroque — obsługa błędów startowych */
window.addEventListener('error', function (e) {
    var boot = document.getElementById('boot');
    if (boot && !boot.classList.contains('hidden')) {
        var sub = boot.querySelector('.boot-sub');
        if (sub) sub.textContent = 'Błąd ładowania — sprawdź konsolę lub uruchom aplikację przez serwer HTTP';
        console.error(e.error || e.message);
    }
});
