Pod::Spec.new do |s|
  s.name = 'AIbertPhotoPicker'
  s.version = '0.1.0'
  s.summary = 'Immediate photo selection with deferred, cancellable file loading.'
  s.description = s.summary
  s.license = { :type => 'Apache-2.0' }
  s.author = 'AIbert'
  s.homepage = 'https://github.com/llcccww12/AIbert-V2'
  s.source = { git: s.homepage }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
