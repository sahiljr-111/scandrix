$exclPattern='\\node_modules\\|\\.git\\|\\.next\\|\\.turbo\\|\\dist\\node_modules\\';
$files = Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch $exclPattern } | Where-Object { Select-String -Pattern '(?i)SCANDRIX' -Path $_.FullName -Quiet }
foreach($f in $files){
    try{
        $c=Get-Content -Raw -Path $f.FullName
    } catch{ Write-Output "Skip binary: $($f.FullName)"; continue }
    $nc=$c -replace 'SCANDRIX','SCANDRIX' -replace 'SCANDRIX','Scandrix' -replace 'SCANDRIX','scandrix'
    if($nc -ne $c){
        Set-Content -Path $f.FullName -Value $nc
        Write-Output "Updated: $($f.FullName)"
    }
}

